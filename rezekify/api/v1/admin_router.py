"""Admin API Router (/api/v1/admin/*) for Shared AI, quotas, rate limits, and user management."""

from datetime import datetime, timezone
import json
import logging
import math
from typing import Any, Dict, List, Literal, Optional, cast
from uuid import UUID

from fastapi import APIRouter, Body, Depends, HTTPException, Query, status
from sqlalchemy import or_
from sqlalchemy.orm import Session, selectinload

from rezekify.agent.providers import validate_base_url
from rezekify.api.deps import get_db, require_admin
from rezekify.core.crypto import decrypt_key, encrypt_key, mask_key
from rezekify.core.rate_limit import RateLimiter
from rezekify.core.timezone import app_today
from rezekify.db.models import (
    AIProtocol,
    AIProvider,
    AdminAuditLog,
    PlatformAIConfig,
    PlatformDailyAIUsage,
    SharedAIKey,
    SharedAIModel,
    SharedAIProtocol,
    SharedAIProvider,
    User,
    UserDailyAIUsage,
    UserSettings,
    utc_now,
)
from rezekify.schemas.admin import (
    AdminActionResponse,
    AdminAuditLogItem,
    AdminOverviewResponse,
    AdminUserItemResponse,
    AdminUserQuotaUpdateRequest,
    AdminUsersListResponse,
    DiscoveredModelItemResponse,
    PlatformAIConfigResponse,
    PlatformAIConfigUpdateRequest,
    ProviderHealthSummary,
    SharedKeyCreateRequest,
    SharedKeyResponse,
    SharedKeyUpdateRequest,
    SharedModelBatchCreateRequest,
    SharedModelBatchCreateResponse,
    SharedModelCreateRequest,
    SharedModelResponse,
    SharedModelUpdateRequest,
    SharedProviderCreateRequest,
    SharedProviderDiscoverRequest,
    SharedProviderDiscoverResponse,
    SharedProviderResponse,
    SharedProviderTestRequest,
    SharedProviderTestResponse,
    SharedProviderUpdateRequest,
)
from rezekify.schemas.settings import validate_ai_credentials
from rezekify.services.ai_quota import get_or_create_platform_config
from rezekify.services.model_discovery import ModelDiscoveryError, discover_provider_models

logger = logging.getLogger(__name__)

admin_limiter = RateLimiter(max_requests=60, window_seconds=60)
admin_router = APIRouter(dependencies=[Depends(admin_limiter), Depends(require_admin)])


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _cooldown_state(key: SharedAIKey, now_utc: datetime) -> tuple[bool, int]:
    if key.cooldown_until is None:
        return False, 0
    remaining = (_as_utc(key.cooldown_until) - now_utc).total_seconds()
    if remaining <= 0:
        return False, 0
    return True, max(1, math.ceil(remaining))


def _to_key_response(key: SharedAIKey, now_utc: Optional[datetime] = None) -> SharedKeyResponse:
    now = now_utc or _as_utc(utc_now())
    in_cooldown, remaining = _cooldown_state(key, now)
    return SharedKeyResponse(
        id=str(key.id),
        provider_id=str(key.provider_id),
        label=key.label,
        key_hint=key.key_hint,
        is_enabled=bool(key.is_enabled),
        is_in_cooldown=in_cooldown,
        cooldown_remaining_seconds=remaining,
        cooldown_until=key.cooldown_until,
        failure_count=int(key.failure_count or 0),
        last_error=key.last_error,
        last_used_at=key.last_used_at,
        created_at=key.created_at,
    )


def _to_model_response(model: SharedAIModel) -> SharedModelResponse:
    return SharedModelResponse(
        id=str(model.id),
        provider_id=str(model.provider_id),
        model_name=model.model_name,
        display_name=model.display_name,
        supports_text=bool(model.supports_text),
        supports_vision=bool(model.supports_vision),
        supports_audio=bool(model.supports_audio),
        priority=int(model.priority),
        is_enabled=bool(model.is_enabled),
        is_user_selectable=bool(model.is_user_selectable),
        created_at=model.created_at,
    )


def _to_provider_response(
    provider: SharedAIProvider, now_utc: Optional[datetime] = None
) -> SharedProviderResponse:
    now = now_utc or _as_utc(utc_now())
    ordered_keys = sorted(provider.keys, key=lambda k: k.created_at)
    ordered_models = sorted(provider.models, key=lambda m: (m.priority, m.created_at))
    return SharedProviderResponse(
        id=str(provider.id),
        name=provider.name,
        protocol=provider.protocol,
        base_url=provider.base_url,
        priority=int(provider.priority),
        is_enabled=bool(provider.is_enabled),
        created_at=provider.created_at,
        updated_at=provider.updated_at,
        keys=[_to_key_response(k, now) for k in ordered_keys],
        models=[_to_model_response(m) for m in ordered_models],
    )


def _to_config_response(cfg: PlatformAIConfig) -> PlatformAIConfigResponse:
    mode_raw = (cfg.guardrail_mode or "STRICT_FINANCE").upper()
    mode: Literal["STRICT_FINANCE", "APP_ONLY"] = (
        "APP_ONLY" if mode_raw == "APP_ONLY" else "STRICT_FINANCE"
    )
    return PlatformAIConfigResponse(
        is_shared_ai_paused=bool(cfg.is_shared_ai_paused),
        user_daily_shared_quota=int(cfg.user_daily_shared_quota),
        global_daily_shared_cap=int(cfg.global_daily_shared_cap),
        burst_chat_per_minute=int(cfg.burst_chat_per_minute),
        burst_media_per_minute=int(cfg.burst_media_per_minute),
        burst_byok_per_minute=int(cfg.burst_byok_per_minute),
        guardrail_mode=mode,
        updated_at=cfg.updated_at,
    )


def _record_audit(
    db: Session,
    admin_user_id: UUID,
    action: str,
    target_type: str,
    target_id: str,
    details: Optional[Dict[str, Any]] = None,
) -> None:
    db.add(
        AdminAuditLog(
            admin_user_id=admin_user_id,
            action=action,
            target_type=target_type,
            target_id=target_id,
            details_json=json.dumps(details, default=str) if details is not None else None,
        )
    )


def _get_provider_or_404(db: Session, provider_id: UUID) -> SharedAIProvider:
    provider = (
        db.query(SharedAIProvider)
        .options(selectinload(SharedAIProvider.keys), selectinload(SharedAIProvider.models))
        .filter(SharedAIProvider.id == provider_id)
        .first()
    )
    if not provider:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Provider AI bersama tidak ditemukan.",
        )
    return provider


def _clear_user_model_refs(db: Session, model_ids: List[Any]) -> None:
    if not model_ids:
        return
    db.query(UserSettings).filter(UserSettings.shared_model_id.in_(model_ids)).update(
        {UserSettings.shared_model_id: None}, synchronize_session=False
    )
    db.query(UserSettings).filter(
        UserSettings.shared_model_id.is_(None),
        UserSettings.ai_provider == AIProvider.SYSTEM,
        UserSettings.is_custom_ai_enabled.is_(False),
    ).update({UserSettings.ai_model: "auto"}, synchronize_session=False)


def _summarize_provider_health(
    provider: SharedAIProvider, now_utc: datetime
) -> ProviderHealthSummary:
    healthy = cooldown = disabled = max_rem = 0
    for k in provider.keys:
        if not k.is_enabled:
            disabled += 1
            continue
        in_cd, rem = _cooldown_state(k, now_utc)
        if in_cd:
            cooldown += 1
            max_rem = max(max_rem, rem)
        else:
            healthy += 1
    enabled_models = sum(1 for m in provider.models if m.is_enabled)
    return ProviderHealthSummary(
        id=str(provider.id),
        name=provider.name,
        protocol=provider.protocol,
        priority=int(provider.priority),
        is_enabled=bool(provider.is_enabled),
        healthy_keys_count=healthy,
        cooldown_keys_count=cooldown,
        disabled_keys_count=disabled,
        enabled_models_count=enabled_models,
        total_models_count=len(provider.models),
        max_cooldown_remaining_seconds=max_rem,
    )


def _parse_audit_details(raw: Optional[str]) -> Optional[Dict[str, Any]]:
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else None
    except (json.JSONDecodeError, TypeError):
        return None


def _build_audit_items(db: Session, limit: int = 20) -> List[AdminAuditLogItem]:
    logs = (
        db.query(AdminAuditLog)
        .order_by(AdminAuditLog.created_at.desc())
        .limit(limit)
        .all()
    )
    admin_ids = {log.admin_user_id for log in logs if log.admin_user_id is not None}
    email_map: Dict[UUID, str] = {}
    if admin_ids:
        rows = db.query(User.id, User.email).filter(User.id.in_(admin_ids)).all()
        email_map = {uid: email for uid, email in rows}
    return [
        AdminAuditLogItem(
            id=str(log.id),
            admin_user_id=str(log.admin_user_id) if log.admin_user_id else None,
            admin_email=email_map.get(log.admin_user_id) if log.admin_user_id else None,
            action=log.action,
            target_type=log.target_type,
            target_id=log.target_id,
            details=_parse_audit_details(log.details_json),
            created_at=log.created_at,
        )
        for log in logs
    ]


@admin_router.get("/overview", response_model=AdminOverviewResponse)
def get_admin_overview(db: Session = Depends(get_db)) -> AdminOverviewResponse:
    """Returns today's WIB Shared AI exhibition metrics, provider/key health, and audit logs."""
    cfg = get_or_create_platform_config(db)
    today = app_today()
    platform_usage = (
        db.query(PlatformDailyAIUsage)
        .filter(PlatformDailyAIUsage.usage_date == today)
        .first()
    )
    providers = (
        db.query(SharedAIProvider)
        .options(selectinload(SharedAIProvider.keys), selectinload(SharedAIProvider.models))
        .order_by(SharedAIProvider.priority.asc(), SharedAIProvider.created_at.asc())
        .all()
    )
    now_utc = _as_utc(utc_now())
    summaries = [_summarize_provider_health(p, now_utc) for p in providers]
    healthy_total = sum(s.healthy_keys_count for s, p in zip(summaries, providers) if p.is_enabled)
    cooldown_total = sum(s.cooldown_keys_count for s in summaries)
    disabled_total = sum(s.disabled_keys_count for s in summaries)
    return AdminOverviewResponse(
        usage_date=today,
        is_shared_ai_paused=bool(cfg.is_shared_ai_paused),
        requests_today=int(platform_usage.request_count) if platform_usage else 0,
        global_daily_cap=int(cfg.global_daily_shared_cap),
        guardrail_blocked_today=int(platform_usage.guardrail_blocked_count) if platform_usage else 0,
        rate_limited_today=int(platform_usage.rate_limited_count) if platform_usage else 0,
        healthy_keys_count=healthy_total,
        cooldown_keys_count=cooldown_total,
        disabled_keys_count=disabled_total,
        providers=summaries,
        admin_audit_logs=_build_audit_items(db),
    )


@admin_router.get("/providers", response_model=List[SharedProviderResponse])
def list_providers(db: Session = Depends(get_db)) -> List[SharedProviderResponse]:
    """Lists all Shared AI providers with masked key hints and configured models."""
    providers = (
        db.query(SharedAIProvider)
        .options(selectinload(SharedAIProvider.keys), selectinload(SharedAIProvider.models))
        .order_by(SharedAIProvider.priority.asc(), SharedAIProvider.created_at.asc())
        .all()
    )
    now_utc = _as_utc(utc_now())
    return [_to_provider_response(p, now_utc) for p in providers]


@admin_router.post("/providers", response_model=SharedProviderResponse)
def create_provider(
    payload: SharedProviderCreateRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> SharedProviderResponse:
    """Creates a new Shared AI provider."""
    provider = SharedAIProvider(
        name=payload.name,
        protocol=payload.protocol,
        base_url=payload.base_url,
        priority=payload.priority,
        is_enabled=payload.is_enabled,
    )
    db.add(provider)
    db.flush()
    _record_audit(
        db,
        current_admin.id,
        "CREATE_PROVIDER",
        "shared_ai_provider",
        str(provider.id),
        {"name": provider.name, "protocol": provider.protocol.value},
    )
    db.commit()
    db.refresh(provider)
    return _to_provider_response(_get_provider_or_404(db, provider.id))


def _resolve_updated_provider_endpoint(
    provider: SharedAIProvider, payload: SharedProviderUpdateRequest
) -> tuple[SharedAIProtocol, Optional[str]]:
    new_protocol = cast(
        SharedAIProtocol,
        payload.protocol if payload.protocol is not None else provider.protocol,
    )
    new_base_url = cast(
        Optional[str],
        payload.base_url if "base_url" in payload.model_fields_set else provider.base_url,
    )
    if new_protocol == SharedAIProtocol.GEMINI:
        return new_protocol, new_base_url
    if not new_base_url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="base_url wajib diisi untuk protokol OpenAI atau Anthropic.",
        )
    try:
        return new_protocol, validate_base_url(new_base_url, resolve=False)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@admin_router.put("/providers/{provider_id}", response_model=SharedProviderResponse)
def update_provider(
    provider_id: UUID,
    payload: SharedProviderUpdateRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> SharedProviderResponse:
    """Updates an existing Shared AI provider while enforcing protocol URL rules."""
    provider = _get_provider_or_404(db, provider_id)
    new_protocol, new_base_url = _resolve_updated_provider_endpoint(provider, payload)
    if payload.name is not None:
        provider.name = payload.name
    if payload.priority is not None:
        provider.priority = payload.priority
    if payload.is_enabled is not None:
        provider.is_enabled = payload.is_enabled
    provider.protocol = new_protocol
    provider.base_url = new_base_url
    _record_audit(
        db,
        current_admin.id,
        "UPDATE_PROVIDER",
        "shared_ai_provider",
        str(provider.id),
        {"name": provider.name, "is_enabled": provider.is_enabled},
    )
    db.commit()
    return _to_provider_response(_get_provider_or_404(db, provider.id))


@admin_router.delete("/providers/{provider_id}", response_model=AdminActionResponse)
def delete_provider(
    provider_id: UUID,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> AdminActionResponse:
    """Deletes a Shared AI provider and safely reverts affected users to Auto."""
    provider = _get_provider_or_404(db, provider_id)
    _clear_user_model_refs(db, [m.id for m in provider.models])
    prov_name = provider.name
    db.delete(provider)
    _record_audit(
        db,
        current_admin.id,
        "DELETE_PROVIDER",
        "shared_ai_provider",
        str(provider_id),
        {"name": prov_name},
    )
    db.commit()
    return AdminActionResponse(message="Provider AI bersama berhasil dihapus.")


@admin_router.post("/providers/{provider_id}/keys", response_model=SharedKeyResponse)
def create_provider_key(
    provider_id: UUID,
    payload: SharedKeyCreateRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> SharedKeyResponse:
    """Encrypts and stores a new API key under a Shared AI provider."""
    provider = _get_provider_or_404(db, provider_id)
    key = SharedAIKey(
        provider_id=provider.id,
        label=payload.label,
        encrypted_key=encrypt_key(payload.api_key),
        key_hint=mask_key(payload.api_key),
        is_enabled=payload.is_enabled,
    )
    db.add(key)
    db.flush()
    _record_audit(
        db,
        current_admin.id,
        "CREATE_KEY",
        "shared_ai_key",
        str(key.id),
        {"provider_id": str(provider.id), "key_hint": key.key_hint},
    )
    db.commit()
    db.refresh(key)
    return _to_key_response(key)


@admin_router.put("/keys/{key_id}", response_model=SharedKeyResponse)
def update_provider_key(
    key_id: UUID,
    payload: SharedKeyUpdateRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> SharedKeyResponse:
    """Updates key status/label, rotates key if provided, or resets active cooldown."""
    key = db.query(SharedAIKey).filter(SharedAIKey.id == key_id).first()
    if not key:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kunci API tidak ditemukan.")
    if payload.label is not None:
        key.label = payload.label
    if payload.is_enabled is not None:
        key.is_enabled = payload.is_enabled
    if payload.api_key is not None:
        key.encrypted_key = encrypt_key(payload.api_key)
        key.key_hint = mask_key(payload.api_key)
    if payload.reset_cooldown:
        key.cooldown_until = None
        key.failure_count = 0
        key.last_error = None
    _record_audit(
        db,
        current_admin.id,
        "UPDATE_KEY",
        "shared_ai_key",
        str(key.id),
        {"is_enabled": key.is_enabled, "reset_cooldown": payload.reset_cooldown},
    )
    db.commit()
    db.refresh(key)
    return _to_key_response(key)


@admin_router.delete("/keys/{key_id}", response_model=AdminActionResponse)
def delete_provider_key(
    key_id: UUID,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> AdminActionResponse:
    """Deletes a Shared AI API key."""
    key = db.query(SharedAIKey).filter(SharedAIKey.id == key_id).first()
    if not key:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kunci API tidak ditemukan.")
    hint = key.key_hint
    db.delete(key)
    _record_audit(
        db,
        current_admin.id,
        "DELETE_KEY",
        "shared_ai_key",
        str(key_id),
        {"key_hint": hint},
    )
    db.commit()
    return AdminActionResponse(message="Kunci API berhasil dihapus.")


def _build_shared_model(provider_id: UUID, payload: SharedModelCreateRequest) -> SharedAIModel:
    return SharedAIModel(
        provider_id=provider_id,
        model_name=payload.model_name,
        display_name=payload.display_name,
        supports_text=payload.supports_text,
        supports_vision=payload.supports_vision,
        supports_audio=payload.supports_audio,
        priority=payload.priority,
        is_enabled=payload.is_enabled,
        is_user_selectable=payload.is_user_selectable,
    )


@admin_router.post("/providers/{provider_id}/models", response_model=SharedModelResponse)
def create_provider_model(
    provider_id: UUID,
    payload: SharedModelCreateRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> SharedModelResponse:
    """Creates a Shared AI model entry under a provider."""
    provider = _get_provider_or_404(db, provider_id)
    model = _build_shared_model(provider.id, payload)
    db.add(model)
    db.flush()
    _record_audit(
        db,
        current_admin.id,
        "CREATE_MODEL",
        "shared_ai_model",
        str(model.id),
        {"provider_id": str(provider.id), "model_name": model.model_name},
    )
    db.commit()
    db.refresh(model)
    return _to_model_response(model)


@admin_router.post("/providers/{provider_id}/models/batch", response_model=SharedModelBatchCreateResponse)
def batch_create_provider_models(
    provider_id: UUID,
    payload: SharedModelBatchCreateRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> SharedModelBatchCreateResponse:
    """Creates multiple Shared AI models in one transaction while skipping existing duplicates."""
    provider = _get_provider_or_404(db, provider_id)
    existing_names = {m.model_name.strip().lower() for m in provider.models}
    seen_in_batch: set[str] = set()
    created_models: List[SharedAIModel] = []
    skipped_existing: List[str] = []

    for item in payload.models:
        norm_name = item.model_name.strip().lower()
        if norm_name in existing_names or norm_name in seen_in_batch:
            skipped_existing.append(item.model_name)
            continue
        seen_in_batch.add(norm_name)
        model = _build_shared_model(provider.id, item)
        db.add(model)
        created_models.append(model)

    db.flush()
    _record_audit(
        db,
        current_admin.id,
        "BATCH_CREATE_MODELS",
        "shared_ai_provider",
        str(provider.id),
        {
            "created_count": len(created_models),
            "skipped_count": len(skipped_existing),
            "model_names": [m.model_name for m in created_models],
        },
    )
    db.commit()
    for model in created_models:
        db.refresh(model)
    return SharedModelBatchCreateResponse(
        created=[_to_model_response(m) for m in created_models],
        skipped_existing=skipped_existing,
    )


@admin_router.put("/models/{model_id}", response_model=SharedModelResponse)
def update_provider_model(
    model_id: UUID,
    payload: SharedModelUpdateRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> SharedModelResponse:
    """Updates capabilities, priority, or visibility of a Shared AI model."""
    model = db.query(SharedAIModel).filter(SharedAIModel.id == model_id).first()
    if not model:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model AI tidak ditemukan.")
    for field_name in (
        "model_name",
        "display_name",
        "supports_text",
        "supports_vision",
        "supports_audio",
        "priority",
        "is_enabled",
        "is_user_selectable",
    ):
        val = getattr(payload, field_name)
        if val is not None:
            setattr(model, field_name, val)
    _record_audit(
        db,
        current_admin.id,
        "UPDATE_MODEL",
        "shared_ai_model",
        str(model.id),
        {"model_name": model.model_name, "is_enabled": model.is_enabled},
    )
    db.commit()
    db.refresh(model)
    return _to_model_response(model)


@admin_router.delete("/models/{model_id}", response_model=AdminActionResponse)
def delete_provider_model(
    model_id: UUID,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> AdminActionResponse:
    """Deletes a Shared AI model and falls back affected user selections to Auto."""
    model = db.query(SharedAIModel).filter(SharedAIModel.id == model_id).first()
    if not model:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model AI tidak ditemukan.")
    _clear_user_model_refs(db, [model.id])
    model_name = model.model_name
    db.delete(model)
    _record_audit(
        db,
        current_admin.id,
        "DELETE_MODEL",
        "shared_ai_model",
        str(model_id),
        {"model_name": model_name},
    )
    db.commit()
    return AdminActionResponse(message="Model AI berhasil dihapus.")


def _resolve_test_key(provider: SharedAIProvider, key_id: Optional[str]) -> SharedAIKey:
    if key_id:
        try:
            target_id = UUID(key_id)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID kunci API tidak valid.") from exc
        match = next((k for k in provider.keys if k.id == target_id), None)
        if not match:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kunci API provider tidak ditemukan.")
        return match
    now_utc = _as_utc(utc_now())
    ordered = sorted(
        provider.keys,
        key=lambda k: (
            not k.is_enabled,
            k.cooldown_until is not None and _as_utc(k.cooldown_until) > now_utc,
            k.created_at,
        ),
    )
    if not ordered:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provider belum memiliki kunci API untuk diuji. Tambahkan minimal satu kunci API terlebih dahulu.",
        )
    return ordered[0]


def _resolve_test_model_name(
    provider: SharedAIProvider, payload: SharedProviderTestRequest
) -> str:
    if payload.model_name:
        return payload.model_name
    if payload.model_id:
        try:
            target_id = UUID(payload.model_id)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID model tidak valid.") from exc
        match = next((m for m in provider.models if m.id == target_id), None)
        if not match:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model provider tidak ditemukan.")
        return match.model_name
    ordered = sorted(provider.models, key=lambda m: (not m.is_enabled, m.priority, m.created_at))
    if ordered:
        return ordered[0].model_name
    if provider.protocol == SharedAIProtocol.GEMINI:
        return "gemini-2.5-flash"
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Provider belum memiliki model untuk diuji. Tambahkan minimal satu model terlebih dahulu.",
    )


def _sanitize_gemini_probe_error(exc: Exception) -> str:
    lower = (str(exc) or "").lower()
    if any(tok in lower for tok in ("401", "403", "unauthenticated", "api_key_invalid", "invalid api key", "permission_denied")):
        return (
            "Kunci API ditolak oleh layanan AI karena tidak valid atau kedaluwarsa. "
            "Periksa kembali kunci API lalu coba uji lagi."
        )
    if any(tok in lower for tok in ("429", "resource_exhausted", "quota", "rate limit")):
        return (
            "Layanan AI sedang membatasi permintaan karena kuota atau batas laju tercapai. "
            "Tunggu beberapa saat lalu coba uji lagi."
        )
    return "Tidak dapat terhubung ke layanan AI. Periksa konfigurasi provider atau koneksi server lalu coba uji lagi."


def _probe_gemini(raw_key: str, model_name: str, base_url: Optional[str]) -> tuple[bool, str]:
    if base_url:
        try:
            validate_base_url(base_url, resolve=True)
        except ValueError as exc:
            return False, str(exc)
    try:
        from google import genai

        client = genai.Client(api_key=raw_key)
        client.models.generate_content(model=model_name, contents="ping")
        return True, "Koneksi ke endpoint GEMINI berhasil diverifikasi."
    except Exception as exc:
        logger.warning("Admin Gemini probe failed for model=%s: %s", model_name, type(exc).__name__)
        return False, _sanitize_gemini_probe_error(exc)


@admin_router.post("/providers/{provider_id}/test", response_model=SharedProviderTestResponse)
def test_provider_connection(
    provider_id: UUID,
    payload: Optional[SharedProviderTestRequest] = Body(default=None),
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> SharedProviderTestResponse:
    """Tests connectivity for a Shared AI provider using its encrypted key and SSRF-safe URL."""
    req = payload or SharedProviderTestRequest()
    provider = _get_provider_or_404(db, provider_id)
    key = _resolve_test_key(provider, req.key_id)
    model_name = _resolve_test_model_name(provider, req)
    try:
        raw_key = decrypt_key(key.encrypted_key)
    except ValueError:
        return SharedProviderTestResponse(
            valid=False,
            message="Kunci API tersimpan tidak dapat didekripsi. Silakan simpan ulang kunci API lalu coba uji lagi.",
            provider_id=str(provider.id),
            key_id=str(key.id),
            model_name=model_name,
        )

    if provider.protocol == SharedAIProtocol.GEMINI:
        valid, message = _probe_gemini(raw_key, model_name, provider.base_url)
    else:
        valid, message = validate_ai_credentials(
            protocol=AIProtocol(provider.protocol.value),
            base_url=provider.base_url or "",
            api_key=raw_key,
            model=model_name,
        )

    _record_audit(
        db,
        current_admin.id,
        "TEST_PROVIDER",
        "shared_ai_provider",
        str(provider.id),
        {"key_id": str(key.id), "model_name": model_name, "valid": valid},
    )
    db.commit()
    return SharedProviderTestResponse(
        valid=valid,
        message=message,
        provider_id=str(provider.id),
        key_id=str(key.id),
        model_name=model_name,
    )


@admin_router.post("/providers/{provider_id}/discover-models", response_model=SharedProviderDiscoverResponse)
def discover_provider_models_endpoint(
    provider_id: UUID,
    payload: Optional[SharedProviderDiscoverRequest] = Body(default=None),
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> SharedProviderDiscoverResponse:
    """Discovers active models from a provider endpoint using its encrypted API key."""
    req = payload or SharedProviderDiscoverRequest()
    provider = _get_provider_or_404(db, provider_id)
    key = _resolve_test_key(provider, req.key_id)
    try:
        raw_key = decrypt_key(key.encrypted_key)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Kunci API tersimpan tidak dapat didekripsi. Silakan simpan ulang kunci API lalu coba lagi.",
        ) from exc

    try:
        pricing_available, discovered = discover_provider_models(provider, raw_key)
    except ModelDiscoveryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    existing_names = {m.model_name.strip().lower() for m in provider.models}
    items = [
        DiscoveredModelItemResponse(
            model_name=item.model_name,
            display_name=item.display_name,
            is_free=item.is_free,
            free_tier_label=item.free_tier_label,
            supports_text=item.supports_text,
            supports_vision=item.supports_vision,
            supports_audio=item.supports_audio,
            already_registered=item.model_name.strip().lower() in existing_names,
            context_length=item.context_length,
        )
        for item in discovered
    ]
    _record_audit(
        db,
        current_admin.id,
        "DISCOVER_MODELS",
        "shared_ai_provider",
        str(provider.id),
        {"key_id": str(key.id), "discovered_count": len(items)},
    )
    db.commit()
    return SharedProviderDiscoverResponse(
        provider_id=str(provider.id),
        protocol=provider.protocol,
        pricing_available=pricing_available,
        models=items,
    )


@admin_router.get("/config", response_model=PlatformAIConfigResponse)
def get_platform_config(db: Session = Depends(get_db)) -> PlatformAIConfigResponse:
    """Returns global Shared AI quota, burst rate limits, pause switch, and guardrail mode."""
    return _to_config_response(get_or_create_platform_config(db))


@admin_router.put("/config", response_model=PlatformAIConfigResponse)
def update_platform_config(
    payload: PlatformAIConfigUpdateRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> PlatformAIConfigResponse:
    """Updates global Shared AI quota, burst rate limits, pause switch, and guardrail mode."""
    cfg = get_or_create_platform_config(db)
    changed: Dict[str, Any] = {}
    for field_name in (
        "is_shared_ai_paused",
        "user_daily_shared_quota",
        "global_daily_shared_cap",
        "burst_chat_per_minute",
        "burst_media_per_minute",
        "burst_byok_per_minute",
        "guardrail_mode",
    ):
        val = getattr(payload, field_name)
        if val is not None:
            setattr(cfg, field_name, val)
            changed[field_name] = val
    cfg.updated_at = utc_now()
    _record_audit(db, current_admin.id, "UPDATE_PLATFORM_CONFIG", "platform_ai_config", "1", changed)
    db.commit()
    db.refresh(cfg)
    return _to_config_response(cfg)


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _build_user_item(
    user: User, usage: Optional[UserDailyAIUsage], default_quota: int
) -> AdminUserItemResponse:
    used = int(usage.request_count) if usage else 0
    bonus = int(usage.bonus_quota) if usage else 0
    base_limit = user.custom_daily_ai_limit if user.custom_daily_ai_limit is not None else default_quota
    effective = max(0, int(base_limit) + bonus)
    return AdminUserItemResponse(
        id=str(user.id),
        email=user.email,
        full_name=user.full_name,
        is_admin=bool(user.is_admin),
        custom_daily_ai_limit=user.custom_daily_ai_limit,
        used_today=used,
        bonus_today=bonus,
        effective_limit=effective,
        remaining_today=max(0, effective - used),
        guardrail_blocked_today=int(usage.guardrail_blocked_count) if usage else 0,
        rate_limited_today=int(usage.rate_limited_count) if usage else 0,
        created_at=user.created_at,
    )


@admin_router.get("/users", response_model=AdminUsersListResponse)
def list_admin_users(
    search: Optional[str] = Query(default=None, max_length=100),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> AdminUsersListResponse:
    """Searches users by email/name and returns today's WIB Shared AI quota metrics."""
    cfg = get_or_create_platform_config(db)
    today = app_today()
    query = db.query(User)
    if search and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        query = query.filter(
            or_(
                User.email.ilike(pattern, escape="\\"),
                User.full_name.ilike(pattern, escape="\\"),
            )
        )
    total = query.count()
    users = query.order_by(User.created_at.desc()).offset(offset).limit(limit).all()
    user_ids = [u.id for u in users]
    usage_map: Dict[UUID, UserDailyAIUsage] = {}
    if user_ids:
        rows = (
            db.query(UserDailyAIUsage)
            .filter(UserDailyAIUsage.usage_date == today, UserDailyAIUsage.user_id.in_(user_ids))
            .all()
        )
        usage_map = {r.user_id: r for r in rows}
    items = [_build_user_item(u, usage_map.get(u.id), int(cfg.user_daily_shared_quota)) for u in users]
    return AdminUsersListResponse(items=items, total=total, usage_date=today)


def _apply_daily_usage_override(
    db: Session,
    user_id: UUID,
    payload: AdminUserQuotaUpdateRequest,
) -> Optional[UserDailyAIUsage]:
    today = app_today()
    usage = (
        db.query(UserDailyAIUsage)
        .filter(UserDailyAIUsage.user_id == user_id, UserDailyAIUsage.usage_date == today)
        .first()
    )
    if usage is None and (payload.bonus_delta is not None or payload.reset_today_usage):
        usage = UserDailyAIUsage(user_id=user_id, usage_date=today)
        db.add(usage)
        db.flush()
    if usage is not None and (payload.bonus_delta is not None or payload.reset_today_usage):
        if payload.bonus_delta is not None:
            usage.bonus_quota = max(0, int(usage.bonus_quota or 0) + payload.bonus_delta)
        if payload.reset_today_usage:
            usage.request_count = 0
        usage.updated_at = utc_now()
    return usage


@admin_router.post("/users/{user_id}/quota", response_model=AdminUserItemResponse)
def update_user_quota_or_role(
    user_id: UUID,
    payload: AdminUserQuotaUpdateRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(require_admin),
) -> AdminUserItemResponse:
    """Applies daily bonus quota, usage reset, custom limit override, or admin toggle."""
    target_user = db.query(User).filter(User.id == user_id).first()
    if not target_user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pengguna tidak ditemukan.")
    if payload.is_admin is False and target_user.id == current_admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Anda tidak dapat mencabut status administrator akun Anda sendiri. Minta administrator lain untuk mengubah hak akses ini.",
        )

    cfg = get_or_create_platform_config(db)
    usage = _apply_daily_usage_override(db, target_user.id, payload)
    if "custom_daily_ai_limit" in payload.model_fields_set:
        target_user.custom_daily_ai_limit = payload.custom_daily_ai_limit
    was_admin = bool(target_user.is_admin)
    if payload.is_admin is not None:
        target_user.is_admin = payload.is_admin
        if was_admin and payload.is_admin is False:
            target_user.token_version = int(target_user.token_version or 0) + 1

    _record_audit(
        db,
        current_admin.id,
        "UPDATE_USER_QUOTA",
        "user",
        str(target_user.id),
        cast(Dict[str, Any], payload.model_dump(exclude_unset=True)),
    )
    db.commit()
    db.refresh(target_user)
    if usage is not None:
        db.refresh(usage)
    return _build_user_item(target_user, usage, int(cfg.user_daily_shared_quota))
