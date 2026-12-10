"""Pydantic schemas for Admin API (/api/v1/admin/*)."""

from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

from rezekify.agent.providers import validate_base_url
from rezekify.db.models import SharedAIProtocol


def _strip_if_str(v: object) -> object:
    return v.strip() if isinstance(v, str) else v


def _strip_optional_nonempty(v: object) -> object:
    if isinstance(v, str):
        cleaned = v.strip()
        return cleaned if cleaned else None
    return v


class AdminActionResponse(BaseModel):
    success: bool = True
    message: str


class SharedKeyCreateRequest(BaseModel):
    label: str = Field(default="API Key", max_length=100)
    api_key: str = Field(..., min_length=8, max_length=512)
    is_enabled: bool = True

    @field_validator("label", mode="before")
    @classmethod
    def _normalize_label(cls, v: object) -> str:
        cleaned = str(v).strip() if v is not None else ""
        return cleaned or "API Key"

    @field_validator("api_key", mode="before")
    @classmethod
    def _strip_api_key(cls, v: object) -> object:
        return _strip_if_str(v)


class SharedKeyUpdateRequest(BaseModel):
    label: Optional[str] = Field(default=None, max_length=100)
    is_enabled: Optional[bool] = None
    reset_cooldown: bool = False
    api_key: Optional[str] = Field(default=None, min_length=8, max_length=512)

    @field_validator("label", mode="before")
    @classmethod
    def _strip_label(cls, v: object) -> object:
        return _strip_optional_nonempty(v)

    @field_validator("api_key", mode="before")
    @classmethod
    def _strip_api_key(cls, v: object) -> object:
        return _strip_optional_nonempty(v)


class SharedKeyResponse(BaseModel):
    id: str
    provider_id: str
    label: str
    key_hint: str
    is_enabled: bool
    is_in_cooldown: bool
    cooldown_remaining_seconds: int
    cooldown_until: Optional[datetime] = None
    failure_count: int
    last_error: Optional[str] = None
    last_used_at: Optional[datetime] = None
    created_at: datetime


class SharedModelCreateRequest(BaseModel):
    model_name: str = Field(..., min_length=1, max_length=120)
    display_name: str = Field(..., min_length=1, max_length=120)
    supports_text: bool = True
    supports_vision: bool = False
    supports_audio: bool = False
    priority: int = Field(default=100, ge=1, le=10000)
    is_enabled: bool = True
    is_user_selectable: bool = True

    @field_validator("model_name", "display_name", mode="before")
    @classmethod
    def _strip_names(cls, v: object) -> object:
        return _strip_if_str(v)


class SharedModelUpdateRequest(BaseModel):
    model_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    display_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    supports_text: Optional[bool] = None
    supports_vision: Optional[bool] = None
    supports_audio: Optional[bool] = None
    priority: Optional[int] = Field(default=None, ge=1, le=10000)
    is_enabled: Optional[bool] = None
    is_user_selectable: Optional[bool] = None

    @field_validator("model_name", "display_name", mode="before")
    @classmethod
    def _strip_names(cls, v: object) -> object:
        return _strip_if_str(v)


class SharedModelResponse(BaseModel):
    id: str
    provider_id: str
    model_name: str
    display_name: str
    supports_text: bool
    supports_vision: bool
    supports_audio: bool
    priority: int
    is_enabled: bool
    is_user_selectable: bool
    created_at: datetime


class SharedProviderCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    protocol: SharedAIProtocol
    base_url: Optional[str] = Field(default=None, max_length=512)
    priority: int = Field(default=100, ge=1, le=10000)
    is_enabled: bool = True

    @field_validator("name", mode="before")
    @classmethod
    def _strip_name(cls, v: object) -> object:
        return _strip_if_str(v)

    @field_validator("base_url", mode="before")
    @classmethod
    def _clean_base_url(cls, v: object) -> object:
        return _strip_optional_nonempty(v)

    @model_validator(mode="after")
    def _validate_protocol_url(self) -> "SharedProviderCreateRequest":
        if self.protocol == SharedAIProtocol.GEMINI:
            if self.base_url:
                self.base_url = validate_base_url(self.base_url, resolve=False)
            return self
        if not self.base_url:
            raise ValueError("base_url wajib diisi untuk protokol OpenAI atau Anthropic.")
        self.base_url = validate_base_url(self.base_url, resolve=False)
        return self


class SharedProviderUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    protocol: Optional[SharedAIProtocol] = None
    base_url: Optional[str] = Field(default=None, max_length=512)
    priority: Optional[int] = Field(default=None, ge=1, le=10000)
    is_enabled: Optional[bool] = None

    @field_validator("name", mode="before")
    @classmethod
    def _strip_name(cls, v: object) -> object:
        return _strip_if_str(v)

    @field_validator("base_url", mode="before")
    @classmethod
    def _clean_base_url(cls, v: object) -> object:
        return _strip_optional_nonempty(v)

    @field_validator("base_url")
    @classmethod
    def _validate_nonempty_url(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return validate_base_url(v, resolve=False)


class SharedProviderResponse(BaseModel):
    id: str
    name: str
    protocol: SharedAIProtocol
    base_url: Optional[str] = None
    priority: int
    is_enabled: bool
    created_at: datetime
    updated_at: datetime
    keys: List[SharedKeyResponse] = Field(default_factory=list)
    models: List[SharedModelResponse] = Field(default_factory=list)


class SharedProviderTestRequest(BaseModel):
    key_id: Optional[str] = None
    model_id: Optional[str] = None
    model_name: Optional[str] = Field(default=None, max_length=120)

    @field_validator("model_name", mode="before")
    @classmethod
    def _strip_model_name(cls, v: object) -> object:
        return _strip_optional_nonempty(v)


class SharedProviderTestResponse(BaseModel):
    valid: bool
    message: str
    provider_id: str
    key_id: Optional[str] = None
    model_name: Optional[str] = None


class SharedProviderDiscoverRequest(BaseModel):
    key_id: Optional[str] = None


class DiscoveredModelItemResponse(BaseModel):
    model_name: str
    display_name: str
    is_free: Optional[bool] = None
    free_tier_label: str
    supports_text: bool
    supports_vision: bool
    supports_audio: bool
    already_registered: bool = False
    context_length: Optional[int] = None


class SharedProviderDiscoverResponse(BaseModel):
    provider_id: str
    protocol: SharedAIProtocol
    pricing_available: bool
    models: List[DiscoveredModelItemResponse] = Field(default_factory=list)


class SharedModelBatchCreateRequest(BaseModel):
    models: List[SharedModelCreateRequest] = Field(..., min_length=1, max_length=50)


class SharedModelBatchCreateResponse(BaseModel):
    created: List[SharedModelResponse] = Field(default_factory=list)
    skipped_existing: List[str] = Field(default_factory=list)


class PlatformAIConfigResponse(BaseModel):
    is_shared_ai_paused: bool
    user_daily_shared_quota: int
    global_daily_shared_cap: int
    burst_chat_per_minute: int
    burst_media_per_minute: int
    burst_byok_per_minute: int
    guardrail_mode: Literal["STRICT_FINANCE", "APP_ONLY"]
    updated_at: datetime


class PlatformAIConfigUpdateRequest(BaseModel):
    is_shared_ai_paused: Optional[bool] = None
    user_daily_shared_quota: Optional[int] = Field(default=None, ge=1, le=100000)
    global_daily_shared_cap: Optional[int] = Field(default=None, ge=0, le=10000000)
    burst_chat_per_minute: Optional[int] = Field(default=None, ge=1, le=1000)
    burst_media_per_minute: Optional[int] = Field(default=None, ge=1, le=1000)
    burst_byok_per_minute: Optional[int] = Field(default=None, ge=1, le=1000)
    guardrail_mode: Optional[Literal["STRICT_FINANCE", "APP_ONLY"]] = None


class ProviderHealthSummary(BaseModel):
    id: str
    name: str
    protocol: SharedAIProtocol
    priority: int
    is_enabled: bool
    healthy_keys_count: int
    cooldown_keys_count: int
    disabled_keys_count: int
    enabled_models_count: int
    total_models_count: int
    max_cooldown_remaining_seconds: int


class AdminAuditLogItem(BaseModel):
    id: str
    admin_user_id: Optional[str] = None
    admin_email: Optional[str] = None
    action: str
    target_type: Optional[str] = None
    target_id: Optional[str] = None
    details: Optional[Dict[str, Any]] = None
    created_at: datetime


class AdminOverviewResponse(BaseModel):
    usage_date: date
    is_shared_ai_paused: bool
    requests_today: int
    global_daily_cap: int
    guardrail_blocked_today: int
    rate_limited_today: int
    healthy_keys_count: int
    cooldown_keys_count: int
    disabled_keys_count: int
    providers: List[ProviderHealthSummary] = Field(default_factory=list)
    admin_audit_logs: List[AdminAuditLogItem] = Field(default_factory=list)


class AdminUserItemResponse(BaseModel):
    id: str
    email: str
    full_name: str
    is_admin: bool
    custom_daily_ai_limit: Optional[int] = None
    used_today: int
    bonus_today: int
    effective_limit: int
    remaining_today: int
    guardrail_blocked_today: int
    rate_limited_today: int
    created_at: Optional[datetime] = None


class AdminUsersListResponse(BaseModel):
    items: List[AdminUserItemResponse] = Field(default_factory=list)
    total: int
    usage_date: date


class AdminUserQuotaUpdateRequest(BaseModel):
    bonus_delta: Optional[int] = Field(default=None, ge=-10000, le=10000)
    reset_today_usage: bool = False
    custom_daily_ai_limit: Optional[int] = Field(default=None, ge=1, le=100000)
    is_admin: Optional[bool] = None
