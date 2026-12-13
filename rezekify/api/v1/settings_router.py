"""FastAPI router for user settings, Telegram lifecycle, and AI BYOK configuration."""

from decimal import Decimal
import json
from typing import Any, Dict, List, Optional
import uuid
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, selectinload

from rezekify.api.deps import get_current_user, get_db
from rezekify.core.config import settings as app_settings
from rezekify.core.crypto import decrypt_key, encrypt_key, mask_key
from rezekify.core.rate_limit import RateLimiter
from rezekify.db.models import (
    AIProtocol,
    AIProvider,
    SharedAIModel,
    User,
    UserSettings,
)
from rezekify.schemas.settings import (
    ActiveModelSwitchRequest,
    AIKeyValidateRequest,
    AIKeyValidateResponse,
    AISettingsResponse,
    AISettingsUpdateRequest,
    AvailableModelOption,
    BYOKKeyInput,
    BYOKKeySummary,
    BYOKProfileInput,
    BYOKProfileResponse,
    SettingsResponse,
    SharedQuotaStatusSchema,
    TelegramSettingsResponse,
    TelegramUnlinkResponse,
    UserProfileResponse,
    UserProfileUpdateRequest,
    validate_ai_credentials,
)
from rezekify.services.ai_quota import get_user_shared_quota_status
from rezekify.services.shared_ai import (
    MUSE_MODEL_NAME,
    build_shared_model_options,
    default_auto_model_option,
    muse_bridge_enabled,
)

settings_router = APIRouter()
ai_validate_limiter = RateLimiter(max_requests=10, window_seconds=60)


def _get_or_create_settings(db: Session, user_id) -> UserSettings:
    """Retrieves user settings or creates default record if none exists."""
    settings_rec = db.query(UserSettings).filter_by(user_id=user_id).first()
    if not settings_rec:
        settings_rec = UserSettings(
            user_id=user_id,
            ai_provider=AIProvider.SYSTEM,
            ai_model="gemini-2.5-flash",
            is_custom_ai_enabled=False,
        )
        db.add(settings_rec)
        db.commit()
        db.refresh(settings_rec)
    return settings_rec


def _load_byok_profiles(settings_rec: UserSettings) -> List[Dict[str, Any]]:
    """Loads stored BYOK profiles JSON or synthesizes one entry from legacy columns."""
    # ponytail: JSON array on user_settings assumes <= 20 profiles and <= 10 keys/models per user.
    if settings_rec.byok_profiles_json is not None:
        try:
            parsed = json.loads(settings_rec.byok_profiles_json)
            return [p for p in parsed if isinstance(p, dict)] if isinstance(parsed, list) else []
        except (json.JSONDecodeError, TypeError):
            return []
    if settings_rec.encrypted_api_key and settings_rec.ai_base_url:
        proto = getattr(settings_rec.ai_protocol, "value", str(settings_rec.ai_protocol or "OPENAI"))
        return [{
            "id": "legacy-default",
            "name": "Profil Utama",
            "protocol": proto,
            "base_url": settings_rec.ai_base_url,
            "models": [settings_rec.ai_model] if settings_rec.ai_model else [],
            "active_key_id": "legacy-key-1",
            "keys": [{
                "id": "legacy-key-1",
                "label": "Kunci Utama",
                "encrypted_key": settings_rec.encrypted_api_key,
                "key_hint": settings_rec.key_hint or "",
            }],
        }]
    return []


def _resolve_active_key_id(
    existing_profile: Optional[Dict[str, Any]],
    merged: List[Dict[str, Any]],
    seen_ids: set[str],
    requested_active_key_id: Optional[str],
    flagged_active: Optional[str],
) -> Optional[str]:
    """Determines active_key_id for a merged profile without implicit key rotation."""
    if requested_active_key_id:
        if requested_active_key_id not in seen_ids:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="active_key_id tidak ditemukan pada daftar kunci profil.",
            )
        return requested_active_key_id
    if flagged_active and flagged_active in seen_ids:
        return flagged_active
    prev_active = (existing_profile or {}).get("active_key_id")
    if prev_active and prev_active in seen_ids:
        return prev_active
    return merged[0]["id"] if merged else None


def _merge_single_key(
    k_in: BYOKKeyInput,
    existing_by_id: Dict[str, Dict[str, Any]],
    seen_ids: set[str],
) -> Dict[str, Any]:
    """Encrypts a new key or preserves an existing key by matching key.id."""
    kid = (k_in.id or "").strip() or str(uuid.uuid4())
    if kid in seen_ids:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID kunci API duplikat dalam profil.")
    seen_ids.add(kid)
    raw_key = (k_in.api_key or "").strip()
    if raw_key:
        return {"id": kid, "label": k_in.label, "encrypted_key": encrypt_key(raw_key), "key_hint": mask_key(raw_key)}
    prev = existing_by_id.get(kid)
    if not prev or not prev.get("encrypted_key"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Kunci API wajib diisi untuk '{k_in.label}'.",
        )
    return {"id": kid, "label": k_in.label, "encrypted_key": prev["encrypted_key"], "key_hint": prev.get("key_hint") or ""}


def _merge_profile_keys(
    existing_profile: Optional[Dict[str, Any]],
    incoming_keys: List[BYOKKeyInput],
    requested_active_key_id: Optional[str],
) -> tuple[List[Dict[str, Any]], Optional[str]]:
    """Merges incoming key inputs with stored encrypted keys by key.id."""
    existing_by_id = {
        k["id"]: k for k in (existing_profile or {}).get("keys", []) if isinstance(k, dict) and k.get("id")
    }
    merged: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()
    flagged_active: Optional[str] = None
    for k_in in incoming_keys:
        entry = _merge_single_key(k_in, existing_by_id, seen_ids)
        merged.append(entry)
        if k_in.is_active and flagged_active is None:
            flagged_active = entry["id"]
    active_kid = _resolve_active_key_id(existing_profile, merged, seen_ids, requested_active_key_id, flagged_active)
    return merged, active_kid


def _merge_profiles_payload(
    existing_profiles: List[Dict[str, Any]],
    incoming_profiles: List[BYOKProfileInput],
) -> List[Dict[str, Any]]:
    """Builds serialized profile list while preserving unchanged encrypted keys."""
    existing_by_id = {p["id"]: p for p in existing_profiles if p.get("id")}
    merged_profiles: List[Dict[str, Any]] = []
    seen_pids: set[str] = set()
    for p_in in incoming_profiles:
        pid = (p_in.id or "").strip() or str(uuid.uuid4())
        if pid in seen_pids:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID profil BYOK tidak boleh duplikat.")
        seen_pids.add(pid)
        merged_keys, active_kid = _merge_profile_keys(existing_by_id.get(pid), p_in.keys, p_in.active_key_id)
        merged_profiles.append({
            "id": pid,
            "name": p_in.name,
            "protocol": p_in.protocol.value,
            "base_url": p_in.base_url,
            "models": list(p_in.models),
            "active_key_id": active_kid,
            "keys": merged_keys,
        })
    return merged_profiles


def _build_available_models(
    profiles: List[Dict[str, Any]], db: Optional[Session] = None
) -> List[AvailableModelOption]:
    """Builds the ordered list of Shared Platform (Auto + selectable models) and saved BYOK options."""
    options = build_shared_model_options(db) if db is not None else [default_auto_model_option()]
    for p in profiles:
        pid, pname = p["id"], p["name"]
        for m in p.get("models", []):
            options.append(
                AvailableModelOption(
                    source=AIProvider.CUSTOM,
                    profile_id=pid,
                    shared_model_id=None,
                    profile_name=pname,
                    model=m,
                    label=f"{pname} · {m}",
                    capabilities=[],
                )
            )
    return options


def _sync_legacy_ai_columns(
    settings_rec: UserSettings,
    is_custom: bool,
    model: str,
    active_profile: Optional[Dict[str, Any]] = None,
    shared_model_id: Optional[UUID] = None,
) -> None:
    """Keeps legacy single-profile UserSettings columns synchronized with active profile."""
    if not is_custom or active_profile is None:
        if model == MUSE_MODEL_NAME and not muse_bridge_enabled():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Model Muse tidak tersedia.",
            )
        settings_rec.is_custom_ai_enabled = False
        settings_rec.ai_provider = AIProvider.SYSTEM
        settings_rec.active_profile_id = None
        settings_rec.shared_model_id = shared_model_id
        settings_rec.ai_protocol = None
        settings_rec.ai_base_url = None
        settings_rec.ai_model = model or "auto"
        return
    active_kid = active_profile.get("active_key_id")
    active_key = next((k for k in active_profile.get("keys", []) if k.get("id") == active_kid), None)
    settings_rec.is_custom_ai_enabled = True
    settings_rec.ai_provider = AIProvider.CUSTOM
    settings_rec.active_profile_id = active_profile["id"]
    settings_rec.shared_model_id = None
    settings_rec.ai_protocol = AIProtocol(active_profile["protocol"])
    settings_rec.ai_base_url = active_profile["base_url"]
    settings_rec.ai_model = model
    if active_key:
        settings_rec.encrypted_api_key = active_key["encrypted_key"]
        settings_rec.key_hint = active_key.get("key_hint")


def _to_profile_response(profile: Dict[str, Any]) -> BYOKProfileResponse:
    """Converts a stored profile dict into a secret-free BYOKProfileResponse."""
    active_kid = profile.get("active_key_id")
    keys = [
        BYOKKeySummary(
            id=k["id"],
            label=k.get("label") or "API Key",
            key_hint=k.get("key_hint") or "",
            is_active=(k["id"] == active_kid),
        )
        for k in profile.get("keys", [])
    ]
    return BYOKProfileResponse(
        id=profile["id"],
        name=profile["name"],
        protocol=AIProtocol(profile["protocol"]),
        base_url=profile["base_url"],
        models=list(profile.get("models") or []),
        active_key_id=active_kid,
        keys=keys,
    )


def _build_shared_quota_schema(
    db: Optional[Session], user_id: Any, user: Optional[User] = None
) -> Optional[SharedQuotaStatusSchema]:
    """Builds SharedQuotaStatusSchema when a database session and user exist."""
    if db is None:
        return None
    target_user = user or db.query(User).filter(User.id == user_id).first()
    if target_user is None:
        return None
    status_obj = get_user_shared_quota_status(db, target_user)
    return SharedQuotaStatusSchema(
        daily_limit=status_obj.daily_limit,
        used_today=status_obj.used_today,
        bonus_today=status_obj.bonus_today,
        remaining_today=status_obj.remaining_today,
        is_paused=status_obj.is_paused,
        is_global_cap_reached=status_obj.is_global_cap_reached,
    )


def _build_ai_settings_response(
    settings_rec: UserSettings,
    db: Optional[Session] = None,
    user: Optional[User] = None,
) -> AISettingsResponse:
    """Serializes UserSettings into AISettingsResponse without exposing raw or encrypted keys."""
    profiles = _load_byok_profiles(settings_rec)
    active_pid = None
    active_shared_id = None
    if settings_rec.is_custom_ai_enabled and settings_rec.ai_provider == AIProvider.CUSTOM:
        active_pid = settings_rec.active_profile_id or (profiles[0]["id"] if len(profiles) == 1 else None)
    elif settings_rec.shared_model_id is not None:
        active_shared_id = str(settings_rec.shared_model_id)
    effective_model = settings_rec.ai_model
    if (
        effective_model == MUSE_MODEL_NAME
        and not settings_rec.is_custom_ai_enabled
        and settings_rec.shared_model_id is None
        and not muse_bridge_enabled()
    ):
        # Stored Muse selection with the bridge off/absent: routing uses
        # Auto, so report Auto and leave no Muse label behind.
        effective_model = "auto"
    return AISettingsResponse(
        is_custom_ai_enabled=settings_rec.is_custom_ai_enabled,
        provider=settings_rec.ai_provider,
        protocol=settings_rec.ai_protocol,
        base_url=settings_rec.ai_base_url,
        model=effective_model,
        has_api_key=bool(settings_rec.encrypted_api_key),
        key_hint=settings_rec.key_hint,
        active_profile_id=active_pid,
        active_shared_model_id=active_shared_id,
        shared_quota=_build_shared_quota_schema(db, settings_rec.user_id, user=user),
        profiles=[_to_profile_response(p) for p in profiles],
        available_models=_build_available_models(profiles, db=db),
    )


def _resolve_shared_model_for_switch(db: Session, shared_model_id: str) -> SharedAIModel:
    """Validates target SharedAIModel exists, is enabled, selectable, and under an enabled provider."""
    try:
        parsed_id = UUID(str(shared_model_id))
    except (ValueError, TypeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="ID model Shared Platform tidak valid.",
        ) from exc
    model_obj = (
        db.query(SharedAIModel)
        .options(selectinload(SharedAIModel.provider))
        .filter(SharedAIModel.id == parsed_id)
        .first()
    )
    if (
        not model_obj
        or not model_obj.is_enabled
        or not model_obj.is_user_selectable
        or not model_obj.provider
        or not model_obj.provider.is_enabled
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Model Shared Platform tidak tersedia atau tidak aktif.",
        )
    return model_obj


def _resolve_profile_for_switch(
    settings_rec: UserSettings, profile_id: Optional[str], model_name: str
) -> Dict[str, Any]:
    """Validates target BYOK profile, model membership, and active key before switching."""
    profile = next((p for p in _load_byok_profiles(settings_rec) if p.get("id") == profile_id), None)
    if not profile:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Profil BYOK tidak ditemukan.")
    if model_name not in profile.get("models", []):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Model tidak terdaftar pada profil ini.")
    active_kid = profile.get("active_key_id")
    active_key = next((k for k in profile.get("keys", []) if k.get("id") == active_kid), None)
    if not active_key or not active_key.get("encrypted_key"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Profil ini belum memiliki kunci API aktif.")
    return profile


def switch_user_active_model(
    db: Session,
    user_id: UUID,
    provider: AIProvider,
    model: str,
    profile_id: Optional[str] = None,
    shared_model_id: Optional[str] = None,
) -> UserSettings:
    """Switches active AI provider/profile/model while preserving saved BYOK profiles."""
    settings_rec = _get_or_create_settings(db, user_id)
    model_name = (model or "").strip()
    if not model_name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Nama model wajib diisi.")
    if provider == AIProvider.SYSTEM:
        if shared_model_id:
            shared_model = _resolve_shared_model_for_switch(db, shared_model_id)
            _sync_legacy_ai_columns(
                settings_rec, False, shared_model.model_name, shared_model_id=shared_model.id
            )
        else:
            allowed = ("auto", "gemini-2.5-flash") + (
                (MUSE_MODEL_NAME,) if muse_bridge_enabled() else ()
            )
            if model_name not in allowed:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Model Shared Platform tidak valid.",
                )
            _sync_legacy_ai_columns(settings_rec, False, model_name, shared_model_id=None)
    else:
        profile = _resolve_profile_for_switch(settings_rec, profile_id, model_name)
        _sync_legacy_ai_columns(settings_rec, True, model_name, profile, shared_model_id=None)
    db.commit()
    db.refresh(settings_rec)
    return settings_rec


@settings_router.get("", response_model=SettingsResponse)
@settings_router.get("/", response_model=SettingsResponse)
def get_settings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> SettingsResponse:
    """Returns the current user's Telegram connection status and AI BYOK settings."""
    settings_rec = _get_or_create_settings(db, current_user.id)

    telegram_resp = TelegramSettingsResponse(
        is_connected=current_user.telegram_chat_id is not None,
        telegram_chat_id=current_user.telegram_chat_id,
        bot_username=app_settings.TELEGRAM_BOT_USERNAME,
    )

    ai_resp = _build_ai_settings_response(settings_rec, db=db, user=current_user)

    threshold = (
        current_user.safe_runway_threshold
        if getattr(current_user, "safe_runway_threshold", None) is not None
        else Decimal("30000.00")
    )
    profile_resp = UserProfileResponse(
        id=str(current_user.id),
        email=current_user.email,
        full_name=current_user.full_name,
        monthly_cycle_day=current_user.monthly_cycle_day,
        safe_runway_threshold=threshold,
        is_admin=bool(getattr(current_user, "is_admin", False)),
    )

    return SettingsResponse(telegram=telegram_resp, ai=ai_resp, profile=profile_resp)


@settings_router.put("/profile", response_model=UserProfileResponse)
def update_user_profile(
    payload: UserProfileUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> UserProfileResponse:
    """Updates user profile settings like full name, monthly cycle day, and safe runway threshold."""
    trimmed_full_name: Optional[str] = None
    if payload.full_name is not None:
        trimmed_full_name = payload.full_name.strip()
        if not (2 <= len(trimmed_full_name) <= 100):
            raise HTTPException(
                status_code=422,
                detail="Nama lengkap harus antara 2 dan 100 karakter.",
            )

    if payload.monthly_cycle_day is not None and not (1 <= payload.monthly_cycle_day <= 31):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Hari siklus bulanan harus antara tanggal 1 dan 31.",
        )
    if payload.safe_runway_threshold is not None and payload.safe_runway_threshold <= Decimal("0.00"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Batas Minimum Waspada harus lebih besar dari Rp 0.",
        )

    user = db.query(User).filter_by(id=current_user.id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Pengguna tidak ditemukan.",
        )

    if trimmed_full_name is not None:
        user.full_name = trimmed_full_name
    if payload.monthly_cycle_day is not None:
        user.monthly_cycle_day = payload.monthly_cycle_day
    if payload.safe_runway_threshold is not None:
        user.safe_runway_threshold = payload.safe_runway_threshold

    db.commit()
    db.refresh(user)

    return UserProfileResponse(
        id=str(user.id),
        email=user.email,
        full_name=user.full_name,
        monthly_cycle_day=user.monthly_cycle_day,
        safe_runway_threshold=user.safe_runway_threshold,
        is_admin=bool(getattr(user, "is_admin", False)),
    )


def _resolve_saved_key_for_validation(
    db: Session, user_id: UUID, profile_id: str, key_id: str
) -> str:
    """Looks up and decrypts a saved profile key for server-side validation."""
    settings_rec = db.query(UserSettings).filter_by(user_id=user_id).first()
    if not settings_rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pengaturan BYOK tidak ditemukan.")
    profile = next((p for p in _load_byok_profiles(settings_rec) if p.get("id") == profile_id), None)
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profil BYOK tidak ditemukan.")
    key_entry = next((k for k in profile.get("keys", []) if k.get("id") == key_id), None)
    if not key_entry or not key_entry.get("encrypted_key"):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kunci API tersimpan tidak ditemukan.")
    try:
        return decrypt_key(key_entry["encrypted_key"])
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e


def _pick_active_model(models: List[str], requested_model: Optional[str]) -> str:
    """Validates or selects the active model for an enabled BYOK profile."""
    if requested_model:
        if models and requested_model not in models:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Model aktif tidak terdaftar pada profil yang dipilih.",
            )
        return requested_model
    if not models:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Profil AI kustom aktif harus memiliki minimal satu model.",
        )
    return models[0]


def _pick_active_custom_selection(
    profiles: List[Dict[str, Any]],
    active_profile_id: Optional[str],
    requested_model: Optional[str],
) -> tuple[Dict[str, Any], str]:
    """Validates and returns the active BYOK profile and model when custom AI is enabled."""
    if active_profile_id:
        active = next((p for p in profiles if p["id"] == active_profile_id), None)
    else:
        active = profiles[0] if len(profiles) == 1 else None
    if not active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Profil BYOK aktif tidak ditemukan.")
    active_kid = active.get("active_key_id")
    if not active.get("keys") or not any(k.get("id") == active_kid for k in active["keys"]):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Profil AI kustom aktif harus memiliki minimal satu kunci API.",
        )
    return active, _pick_active_model(active.get("models") or [], requested_model)


def _apply_multi_profile_update(settings_rec: UserSettings, payload: AISettingsUpdateRequest) -> None:
    """Applies a multi-profile BYOK update and synchronizes active legacy columns."""
    existing = _load_byok_profiles(settings_rec)
    merged = _merge_profiles_payload(existing, payload.profiles or [])
    settings_rec.byok_profiles_json = json.dumps(merged)
    if payload.is_custom_ai_enabled:
        active_profile, chosen_model = _pick_active_custom_selection(
            merged, payload.active_profile_id, payload.model
        )
        _sync_legacy_ai_columns(settings_rec, True, chosen_model, active_profile)
        return
    if not merged:
        settings_rec.encrypted_api_key = None
        settings_rec.key_hint = None
    _sync_legacy_ai_columns(settings_rec, False, payload.model or "gemini-2.5-flash")


def _upsert_legacy_profile_key(
    target_profile: Dict[str, Any],
    raw_key: str,
    fallback_enc: Optional[str],
    fallback_hint: Optional[str],
) -> None:
    """Updates or preserves the active key inside a legacy-synced BYOK profile."""
    keys = target_profile.setdefault("keys", [])
    active_kid = target_profile.get("active_key_id")
    active_entry = next((k for k in keys if k.get("id") == active_kid), None)
    if raw_key:
        enc, hint = encrypt_key(raw_key), mask_key(raw_key)
        if active_entry:
            active_entry["encrypted_key"], active_entry["key_hint"] = enc, hint
        else:
            kid = str(uuid.uuid4())
            keys.append({"id": kid, "label": "Kunci Utama", "encrypted_key": enc, "key_hint": hint})
            target_profile["active_key_id"] = kid
        return
    if active_entry and active_entry.get("encrypted_key"):
        return
    if fallback_enc:
        kid = str(uuid.uuid4())
        keys.append({"id": kid, "label": "Kunci Utama", "encrypted_key": fallback_enc, "key_hint": fallback_hint or ""})
        target_profile["active_key_id"] = kid
        return
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Kunci API wajib diisi untuk mengaktifkan AI kustom (BYOK).",
    )


def _find_or_create_legacy_profile(
    profiles: List[Dict[str, Any]], active_profile_id: Optional[str]
) -> Dict[str, Any]:
    """Returns the matching active/first profile or creates a default entry."""
    target = next((p for p in profiles if p.get("id") == active_profile_id), None)
    if target is None and profiles:
        target = profiles[0]
    if target is None:
        target = {"id": str(uuid.uuid4()), "name": "Profil Utama", "models": [], "keys": [], "active_key_id": None}
        profiles.append(target)
    return target


def _update_legacy_profile_fields(target: Dict[str, Any], payload: AISettingsUpdateRequest) -> str:
    """Updates protocol, base_url, and models on a legacy-synced profile."""
    target["protocol"] = payload.protocol.value if payload.protocol else "OPENAI"
    target["base_url"] = payload.base_url or ""
    model_name = (payload.model or "").strip()
    if model_name and model_name not in target["models"]:
        target["models"] = [model_name] if len(target["models"]) <= 1 else [*target["models"], model_name]
    return model_name


def _apply_legacy_ai_update(settings_rec: UserSettings, payload: AISettingsUpdateRequest) -> None:
    """Handles legacy single-profile PUT /api/v1/settings/ai while syncing byok_profiles_json."""
    raw_key = (payload.api_key or "").strip()
    if not payload.is_custom_ai_enabled or payload.provider == AIProvider.SYSTEM:
        if raw_key:
            settings_rec.encrypted_api_key = encrypt_key(raw_key)
            settings_rec.key_hint = mask_key(raw_key)
        _sync_legacy_ai_columns(settings_rec, False, payload.model or "gemini-2.5-flash")
        return
    profiles = _load_byok_profiles(settings_rec)
    target = _find_or_create_legacy_profile(profiles, settings_rec.active_profile_id)
    _upsert_legacy_profile_key(target, raw_key, settings_rec.encrypted_api_key, settings_rec.key_hint)
    model_name = _update_legacy_profile_fields(target, payload)
    settings_rec.byok_profiles_json = json.dumps(profiles)
    _sync_legacy_ai_columns(settings_rec, True, model_name, target)


@settings_router.post(
    "/ai/validate",
    response_model=AIKeyValidateResponse,
    dependencies=[Depends(ai_validate_limiter)],
)
def validate_ai_key(
    payload: AIKeyValidateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> AIKeyValidateResponse:
    """Performs live connectivity verification against the user's custom AI endpoint."""
    raw_key = (payload.api_key or "").strip()
    if not raw_key:
        raw_key = _resolve_saved_key_for_validation(
            db, current_user.id, payload.profile_id or "", payload.key_id or ""
        )
    valid, message = validate_ai_credentials(
        protocol=payload.protocol,
        base_url=payload.base_url,
        api_key=raw_key,
        model=payload.model,
    )
    if not valid:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=message)
    return AIKeyValidateResponse(valid=True, message=message)


@settings_router.put("/ai", response_model=AISettingsResponse)
def update_ai_settings(
    payload: AISettingsUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> AISettingsResponse:
    """Updates AI provider (SYSTEM/CUSTOM), multi-profile BYOK configs, or legacy single-profile settings."""
    settings_rec = _get_or_create_settings(db, current_user.id)
    if payload.profiles is not None:
        _apply_multi_profile_update(settings_rec, payload)
    else:
        _apply_legacy_ai_update(settings_rec, payload)
    db.commit()
    db.refresh(settings_rec)
    return _build_ai_settings_response(settings_rec, db=db, user=current_user)


@settings_router.put("/ai/active-model", response_model=AISettingsResponse)
def switch_active_model(
    payload: ActiveModelSwitchRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> AISettingsResponse:
    """Switches the user's active AI model between Shared Platform and saved BYOK profiles."""
    settings_rec = switch_user_active_model(
        db=db,
        user_id=current_user.id,
        provider=payload.provider,
        model=payload.model,
        profile_id=payload.profile_id,
        shared_model_id=payload.shared_model_id,
    )
    return _build_ai_settings_response(settings_rec, db=db, user=current_user)


@settings_router.post("/telegram/unlink", response_model=TelegramUnlinkResponse)
def unlink_telegram(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TelegramUnlinkResponse:
    """Disconnects the current user's Telegram integration."""
    user = db.query(User).filter_by(id=current_user.id).first()
    if user:
        user.telegram_chat_id = None
        user.telegram_pairing_code = None
        user.pairing_code_expires_at = None
    current_user.telegram_chat_id = None
    current_user.telegram_pairing_code = None
    current_user.pairing_code_expires_at = None
    db.commit()

    return TelegramUnlinkResponse(
        success=True,
        message="Akun Telegram berhasil diputuskan.",
    )
