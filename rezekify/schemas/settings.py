"""Pydantic schemas and live validation logic for user settings and AI BYOK."""

import logging
from decimal import Decimal
from typing import List, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

from rezekify.agent.providers import (
    AuthError,
    BYOKConfig,
    CapabilityUnsupported,
    RateLimitError,
    get_adapter,
    validate_base_url,
)
from rezekify.db.models import AIProtocol, AIProvider

logger = logging.getLogger(__name__)


class TelegramSettingsResponse(BaseModel):
    is_connected: bool
    telegram_chat_id: Optional[int] = None
    bot_username: str


class BYOKKeySummary(BaseModel):
    id: str
    label: str
    key_hint: str
    is_active: bool


class BYOKProfileResponse(BaseModel):
    id: str
    name: str
    protocol: AIProtocol
    base_url: str
    models: List[str]
    active_key_id: Optional[str] = None
    keys: List[BYOKKeySummary]


class AvailableModelOption(BaseModel):
    source: AIProvider
    profile_id: Optional[str] = None
    shared_model_id: Optional[str] = None
    profile_name: str
    model: str
    label: str
    capabilities: List[str] = Field(default_factory=list)


class BYOKKeyInput(BaseModel):
    id: Optional[str] = None
    label: str = "API Key"
    api_key: Optional[str] = None
    is_active: bool = False

    @field_validator("label")
    @classmethod
    def _normalize_label(cls, v: str) -> str:
        cleaned = (v or "").strip()
        return cleaned or "API Key"

    @field_validator("api_key", mode="before")
    @classmethod
    def _blank_api_key_to_none(cls, v: object) -> object:
        if isinstance(v, str) and not v.strip():
            return None
        return v


class BYOKProfileInput(BaseModel):
    id: Optional[str] = None
    name: str
    protocol: AIProtocol
    base_url: str
    models: List[str]
    active_key_id: Optional[str] = None
    keys: List[BYOKKeyInput] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def _validate_name(cls, v: str) -> str:
        cleaned = (v or "").strip()
        if not cleaned:
            raise ValueError("Nama profil wajib diisi.")
        return cleaned

    @field_validator("base_url")
    @classmethod
    def _validate_base_url(cls, v: str) -> str:
        return validate_base_url(v)

    @field_validator("models")
    @classmethod
    def _normalize_models(cls, v: List[str]) -> List[str]:
        return list(dict.fromkeys(m.strip() for m in v if m and m.strip()))


class SharedQuotaStatusSchema(BaseModel):
    daily_limit: int
    used_today: int
    bonus_today: int
    remaining_today: int
    is_paused: bool
    is_global_cap_reached: bool


class AISettingsResponse(BaseModel):
    is_custom_ai_enabled: bool
    provider: AIProvider
    protocol: Optional[AIProtocol] = None
    base_url: Optional[str] = None
    model: str
    has_api_key: bool
    key_hint: Optional[str] = None
    active_profile_id: Optional[str] = None
    active_shared_model_id: Optional[str] = None
    shared_quota: Optional[SharedQuotaStatusSchema] = None
    profiles: List[BYOKProfileResponse] = Field(default_factory=list)
    available_models: List[AvailableModelOption] = Field(default_factory=list)


class UserProfileResponse(BaseModel):
    id: str
    email: str
    full_name: str
    monthly_cycle_day: int
    safe_runway_threshold: Decimal
    is_admin: bool = False


class UserProfileUpdateRequest(BaseModel):
    full_name: Optional[str] = Field(None)
    monthly_cycle_day: Optional[int] = Field(None, ge=1, le=31)
    safe_runway_threshold: Optional[Decimal] = Field(None, gt=Decimal("0.00"))


class SettingsResponse(BaseModel):
    telegram: TelegramSettingsResponse
    ai: AISettingsResponse
    profile: Optional[UserProfileResponse] = None


class AIKeyValidateRequest(BaseModel):
    protocol: AIProtocol
    base_url: str
    api_key: Optional[str] = Field(None, min_length=8, description="Raw API key to test")
    model: Optional[str] = None
    profile_id: Optional[str] = None
    key_id: Optional[str] = None

    @field_validator("api_key", mode="before")
    @classmethod
    def _empty_api_key_to_none(cls, v: object) -> object:
        if isinstance(v, str) and not v.strip():
            return None
        return v

    @field_validator("base_url")
    @classmethod
    def _validate_base_url(cls, v: str) -> str:
        return validate_base_url(v)

    @model_validator(mode="after")
    def _require_key_or_reference(self) -> "AIKeyValidateRequest":
        has_raw = bool(self.api_key and self.api_key.strip())
        has_ref = bool(self.profile_id and self.key_id)
        if not has_raw and not has_ref:
            raise ValueError("api_key atau (profile_id dan key_id) wajib diisi.")
        return self


class AIKeyValidateResponse(BaseModel):
    valid: bool
    message: str


class ActiveModelSwitchRequest(BaseModel):
    provider: AIProvider
    profile_id: Optional[str] = None
    shared_model_id: Optional[str] = None
    model: str = Field(..., min_length=1)

    @field_validator("model")
    @classmethod
    def _strip_model(cls, v: str) -> str:
        cleaned = (v or "").strip()
        if not cleaned:
            raise ValueError("model wajib diisi.")
        return cleaned


class AISettingsUpdateRequest(BaseModel):
    is_custom_ai_enabled: bool
    provider: Optional[AIProvider] = None
    protocol: Optional[AIProtocol] = None
    base_url: Optional[str] = None
    model: Optional[str] = None
    api_key: Optional[str] = Field(
        None,
        description="New raw API key to store. If omitted or empty, preserves existing stored key.",
    )
    active_profile_id: Optional[str] = None
    profiles: Optional[List[BYOKProfileInput]] = None

    def _validate_legacy_fields(self) -> None:
        if not (self.model and self.model.strip()):
            raise ValueError("model wajib diisi.")
        self.model = self.model.strip()
        if not (self.is_custom_ai_enabled and self.provider == AIProvider.CUSTOM):
            return
        if self.protocol is None:
            raise ValueError("protocol wajib diisi untuk AI kustom (BYOK).")
        if not self.base_url:
            raise ValueError("base_url wajib diisi untuk AI kustom (BYOK).")
        # https + SSRF check (hermetic: IP-literal only, no DNS in schema).
        self.base_url = validate_base_url(self.base_url)

    @model_validator(mode="after")
    def _require_custom_fields(self) -> "AISettingsUpdateRequest":
        if self.provider is None:
            self.provider = AIProvider.CUSTOM if self.is_custom_ai_enabled else AIProvider.SYSTEM
        if self.profiles is not None:
            if self.model is not None:
                self.model = self.model.strip() or None
            return self
        self._validate_legacy_fields()
        return self


class TelegramUnlinkResponse(BaseModel):
    success: bool
    message: str


def validate_ai_credentials(
    protocol: AIProtocol,
    base_url: str,
    api_key: str,
    model: Optional[str] = None,
) -> tuple[bool, str]:
    """Tests BYOK credentials by pinging the configured protocol adapter.

    Enforces the https + SSRF policy (with DNS resolution) before any request.
    """
    clean_key = (api_key or "").strip()
    if not clean_key:
        return False, "Kunci API tidak boleh kosong."

    try:
        safe_url = validate_base_url(base_url, resolve=True)
    except ValueError as e:
        return False, str(e)

    protocol_value = getattr(protocol, "value", str(protocol))
    config = BYOKConfig(
        protocol=protocol_value,
        base_url=safe_url,
        model=(model or "").strip(),
        api_key=clean_key,
    )
    try:
        adapter = get_adapter(config)
        adapter.ping()
        return True, f"Koneksi ke endpoint {protocol_value} berhasil diverifikasi."
    except AuthError:
        return (
            False,
            "Kunci API ditolak oleh layanan AI karena tidak valid atau kedaluwarsa. Periksa kembali API key Anda lalu coba uji lagi.",
        )
    except RateLimitError:
        return (
            False,
            "Layanan AI sedang membatasi permintaan karena kuota atau batas laju tercapai. Tunggu beberapa saat lalu coba uji lagi.",
        )
    except CapabilityUnsupported as e:
        logger.warning("AI capability unsupported for protocol=%s: %s", protocol_value, e)
        return (
            False,
            "Layanan AI yang dipilih belum mendukung fitur atau model ini. Periksa pilihan protokol dan nama model lalu coba uji lagi.",
        )
    except Exception as e:
        logger.warning("AI credential validation failed for protocol=%s: %s", protocol_value, e)
        return (
            False,
            "Tidak dapat terhubung ke layanan AI. Periksa URL layanan atau koneksi server lalu coba uji lagi.",
        )
