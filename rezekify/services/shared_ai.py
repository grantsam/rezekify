"""Multi-provider Shared AI execution planning, key cooldown tracking, and model options."""

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import json
import re
from typing import List, Literal, Optional
from uuid import UUID

from sqlalchemy.orm import Session, selectinload

from rezekify.agent.providers.base import (
    AuthError,
    ProviderError,
    ProviderTimeoutError,
    RateLimitError,
)
from rezekify.core.bridge_auth import bridge_enabled
from rezekify.db.models import (
    AIProvider,
    SharedAIKey,
    SharedAIModel,
    SharedAIProtocol,
    SharedAIProvider,
    UserSettings,
    utc_now,
)
from rezekify.schemas.settings import AvailableModelOption

_SECRET_PATTERNS = (
    re.compile(r"([?&]key=)[^&\s\"']+", re.IGNORECASE),
    re.compile(r"(Bearer\s+)[A-Za-z0-9._-]+", re.IGNORECASE),
    re.compile(r"\b(?:AIza|sk-|gsk_)[A-Za-z0-9_-]{6,}"),
)


@dataclass
class SharedExecutionCandidate:
    """Single executable (model, key) candidate for Shared AI runtime."""

    provider_id: UUID
    provider_name: str
    protocol: SharedAIProtocol
    base_url: Optional[str]
    model_id: UUID
    model_name: str
    display_name: str
    key_id: UUID
    key_hint: str
    encrypted_key: str = field(repr=False)


def _as_utc(dt: datetime) -> datetime:
    """Normalizes naive (SQLite) or aware datetimes to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _sanitize_error_summary(exc: Exception) -> str:
    """Builds a short, secret-free error summary (max 120 chars) for SharedAIKey.last_error."""
    if isinstance(exc, (AuthError, RateLimitError)):
        code = 401 if isinstance(exc, AuthError) else 429
        detail = str(exc).split(":", 1)[-1].strip()
        try:
            parsed = json.loads(detail)
            err = parsed.get("error") if isinstance(parsed, dict) else None
            if isinstance(err, dict) and err.get("message"):
                detail = str(err["message"])
        except (ValueError, TypeError):
            pass
        for idx, pat in enumerate(_SECRET_PATTERNS):
            detail = pat.sub(r"\1***" if idx < 2 else "***", detail)
        detail = " ".join(detail.split())[:90]
        label = "Unauthorized" if code == 401 else "Rate limit"
        return f"HTTP {code}: {detail}"[:120] if detail and detail != label else f"HTTP {code}: {label}"
    if isinstance(exc, ProviderTimeoutError):
        return "Timeout / Service unavailable"
    if isinstance(exc, ProviderError):
        detail = (exc.message or "").strip()
        try:
            parsed = json.loads(detail)
            err = parsed.get("error") if isinstance(parsed, dict) else None
            if isinstance(err, dict) and err.get("message"):
                detail = str(err["message"])
            elif isinstance(err, str):
                detail = err
        except (ValueError, TypeError):
            pass
        for idx, pat in enumerate(_SECRET_PATTERNS):
            detail = pat.sub(r"\1***" if idx < 2 else "***", detail)
        detail = " ".join(detail.split())[:90]
        return f"HTTP {exc.status_code}: {detail}"[:120] if detail else f"HTTP {exc.status_code}"

    text = str(exc) or type(exc).__name__
    for idx, pat in enumerate(_SECRET_PATTERNS):
        repl = r"\1***" if idx < 2 else "***"
        text = pat.sub(repl, text)
    return text.strip()[:120] or type(exc).__name__[:120]


def _cooldown_seconds_for(exc: Exception) -> int:
    """Returns cooldown seconds: 300s on auth/quota(402), 60s on 429/timeout/5xx."""
    if isinstance(exc, AuthError):
        return 300
    if isinstance(exc, ProviderError) and exc.status_code in (401, 402, 403):
        return 300
    lower = (str(exc) or "").lower()
    if any(tok in lower for tok in ("401", "402", "403", "unauthenticated", "api_key_invalid", "invalid api key", "insufficient_quota")):
        return 300
    return 60


def _supports_modality(model: SharedAIModel, modality: Literal["text", "vision", "audio"]) -> bool:
    """Checks whether a SharedAIModel supports the requested modality."""
    if modality == "vision":
        return bool(model.supports_vision)
    if modality == "audio":
        return bool(model.supports_audio)
    return bool(model.supports_text)


def _healthy_keys_ordered(keys: List[SharedAIKey], now_utc: datetime) -> List[SharedAIKey]:
    """Returns enabled non-cooled keys sorted deterministically by health and usage."""
    healthy = [
        k for k in keys
        if k.is_enabled and (k.cooldown_until is None or _as_utc(k.cooldown_until) <= now_utc)
    ]
    epoch = datetime.min.replace(tzinfo=timezone.utc)
    return sorted(
        healthy,
        key=lambda k: (
            k.failure_count or 0,
            k.last_used_at is not None,
            _as_utc(k.last_used_at) if k.last_used_at else epoch,
            _as_utc(k.created_at) if k.created_at else epoch,
            str(k.id),
        ),
    )


def sanitize_shared_error_summary(exc: Exception) -> str:
    """Public wrapper: secret-free one-line provider error summary for logs/payloads."""
    return _sanitize_error_summary(exc)


def has_configured_shared_providers(db: Session) -> bool:
    """Returns True when at least one SharedAIProvider row exists in the database."""
    return db.query(SharedAIProvider.id).first() is not None


def resolve_shared_execution_plan(
    db: Session,
    modality: Literal["text", "vision", "audio"],
    shared_model_id: Optional[UUID] = None,
) -> List[SharedExecutionCandidate]:
    """Builds ordered (model, key) candidates filtered by modality and active cooldowns."""
    query = (
        db.query(SharedAIModel)
        .join(SharedAIProvider, SharedAIModel.provider_id == SharedAIProvider.id)
        .options(selectinload(SharedAIModel.provider).selectinload(SharedAIProvider.keys))
        .filter(SharedAIProvider.is_enabled.is_(True), SharedAIModel.is_enabled.is_(True))
    )
    if shared_model_id is not None:
        query = query.filter(SharedAIModel.id == shared_model_id)

    models = query.order_by(
        SharedAIModel.priority.asc(),
        SharedAIProvider.priority.asc(),
        SharedAIModel.created_at.asc(),
    ).all()

    now_utc = _as_utc(utc_now())
    plan: List[SharedExecutionCandidate] = []
    for model in models:
        if not _supports_modality(model, modality):
            continue
        provider = model.provider
        for key in _healthy_keys_ordered(list(provider.keys), now_utc):
            plan.append(
                SharedExecutionCandidate(
                    provider_id=provider.id,
                    provider_name=provider.name,
                    protocol=provider.protocol,
                    base_url=provider.base_url,
                    model_id=model.id,
                    model_name=model.model_name,
                    display_name=model.display_name,
                    key_id=key.id,
                    key_hint=key.key_hint,
                    encrypted_key=key.encrypted_key,
                )
            )
    return plan


def classify_shared_no_candidate(
    db: Session,
    modality: Literal["text", "vision", "audio"],
    shared_model_id: Optional[UUID] = None,
) -> str:
    """Explains an empty execution plan: cooldown pause vs incomplete configuration.

    Call only when resolve_shared_execution_plan returned no candidates. A model
    that supports the modality but whose enabled keys are all cooling down is a
    temporary pause; anything else (no supporting model, no enabled key) is a
    configuration problem and must not be reported as platform busyness.
    """
    query = (
        db.query(SharedAIModel)
        .join(SharedAIProvider, SharedAIModel.provider_id == SharedAIProvider.id)
        .options(selectinload(SharedAIModel.provider).selectinload(SharedAIProvider.keys))
        .filter(SharedAIProvider.is_enabled.is_(True), SharedAIModel.is_enabled.is_(True))
    )
    if shared_model_id is not None:
        query = query.filter(SharedAIModel.id == shared_model_id)
    now_utc = _as_utc(utc_now())
    for model in query.all():
        if not _supports_modality(model, modality):
            continue
        for key in model.provider.keys:
            if key.is_enabled and key.cooldown_until is not None and _as_utc(key.cooldown_until) > now_utc:
                return "no_candidate_cooldown"
    return "no_candidate_configuration"


def mark_key_cooldown(db: Session, key_id: UUID, exc: Exception) -> None:
    """Records failure count, sanitized error summary, and UTC cooldown_until on a SharedAIKey."""
    key = db.query(SharedAIKey).filter(SharedAIKey.id == key_id).first()
    if not key:
        return
    seconds = _cooldown_seconds_for(exc)
    key.cooldown_until = _as_utc(utc_now()) + timedelta(seconds=seconds)
    key.failure_count = (key.failure_count or 0) + 1
    key.last_error = _sanitize_error_summary(exc)
    db.commit()


def reset_key_cooldown(db: Session, key_id: UUID) -> None:
    """Clears cooldown state and marks last_used_at after a successful SharedAIKey call."""
    key = db.query(SharedAIKey).filter(SharedAIKey.id == key_id).first()
    if not key:
        return
    key.cooldown_until = None
    key.failure_count = 0
    key.last_error = None
    key.last_used_at = _as_utc(utc_now())
    db.commit()


def default_auto_model_option() -> AvailableModelOption:
    """Returns the default platform Auto (Rotasi Otomatis) model option."""
    return AvailableModelOption(
        source=AIProvider.SYSTEM,
        profile_id=None,
        shared_model_id=None,
        profile_name="Model Bawaan Platform",
        model="auto",
        label="Model Bawaan Platform: Auto (Rotasi Otomatis)",
        capabilities=["text", "vision", "audio"],
    )


def _model_capabilities(model: SharedAIModel) -> List[str]:
    """Builds ordered capability tags for a SharedAIModel."""
    caps: List[str] = []
    if model.supports_text:
        caps.append("text")
    if model.supports_vision:
        caps.append("vision")
    if model.supports_audio:
        caps.append("audio")
    return caps


def build_shared_model_options(db: Session) -> List[AvailableModelOption]:
    """Builds SYSTEM chat options: Auto plus selectable text-capable models.

    The gate matches text execution (provider/model enabled, supports_text) so a
    listed model can actually serve chat. Key cooldown deliberately does not hide
    a model: it stays listed and execution reports the temporary pause instead.
    """
    options: List[AvailableModelOption] = [default_auto_model_option()]
    if bridge_enabled():
        options.append(muse_model_option())
    rows = (
        db.query(SharedAIModel)
        .join(SharedAIProvider, SharedAIModel.provider_id == SharedAIProvider.id)
        .options(selectinload(SharedAIModel.provider))
        .filter(
            SharedAIProvider.is_enabled.is_(True),
            SharedAIModel.is_enabled.is_(True),
            SharedAIModel.is_user_selectable.is_(True),
            SharedAIModel.supports_text.is_(True),
        )
        .order_by(
            SharedAIModel.priority.asc(),
            SharedAIProvider.priority.asc(),
            SharedAIModel.created_at.asc(),
        )
        .all()
    )
    for model in rows:
        prov_name = model.provider.name
        options.append(
            AvailableModelOption(
                source=AIProvider.SYSTEM,
                profile_id=None,
                shared_model_id=str(model.id),
                profile_name=prov_name,
                model=model.model_name,
                label=f"{prov_name} · {model.display_name}",
                capabilities=_model_capabilities(model),
            )
        )
    return options


MUSE_MODEL_NAME = "muse"


def muse_model_option() -> AvailableModelOption:
    """Sentinel option for the Muse exhibition agent (long-poll bridge)."""
    return AvailableModelOption(
        source=AIProvider.SYSTEM,
        profile_id=None,
        shared_model_id=None,
        profile_name="Muse",
        model=MUSE_MODEL_NAME,
        label="Muse (Agen Pameran)",
        # No audio: voice files never cross the bridge; web mic is
        # browser dictation that arrives as text.
        capabilities=["text", "vision"],
    )


def muse_bridge_enabled() -> bool:
    """Exhibition mode on AND bridge secret usable; otherwise Muse is absent."""
    return bridge_enabled()


def is_muse_model_active(db: Session, user_id: UUID) -> bool:
    """True when the bridge is enabled and the user selected the Muse model."""
    if not bridge_enabled():
        return False
    rec = db.query(UserSettings).filter(UserSettings.user_id == user_id).first()
    return bool(
        rec
        and rec.ai_model == MUSE_MODEL_NAME
        and not rec.is_custom_ai_enabled
        and rec.shared_model_id is None
    )
