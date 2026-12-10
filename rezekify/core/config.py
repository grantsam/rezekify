"""Application configuration settings using pydantic-settings."""

import json
from typing import Annotated, List, Optional, Union
from cryptography.fernet import Fernet
from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

DEFAULT_DEV_SECRET = "rezekify-secure-random-jwt-key-development"


class Settings(BaseSettings):
    PROJECT_NAME: str = "rezekify"
    ENVIRONMENT: str = "development"
    DEBUG: bool = True
    SHOW_DOCS: bool = False

    # Database
    DATABASE_URL: str = "postgresql+psycopg2://postgres:postgres@localhost:5432/rezekify"
    TEST_DATABASE_URL: str = "sqlite:///:memory:"

    # Timezone for user-facing day boundaries (runway, cycle, daily buckets)
    APP_TIMEZONE: str = "Asia/Jakarta"

    # Security
    SECRET_KEY: str = DEFAULT_DEV_SECRET
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30  # Ephemeral 30 minutes
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7     # 7 days rotation cycle
    COOKIE_SECURE: bool = False            # True in production (HTTPS)
    COOKIE_SAMESITE: str = "lax"
    ALLOWED_ORIGINS: Annotated[List[str], NoDecode] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]

    @field_validator("ALLOWED_ORIGINS", mode="before")
    @classmethod
    def parse_allowed_origins(cls, v: Union[str, List[str]]) -> List[str]:
        # ponytail: parses comma-separated or JSON list strings; upgrade to pydantic AnyHttpUrl if scheme validation needed.
        if isinstance(v, str):
            v_stripped = v.strip()
            if v_stripped.startswith("[") and v_stripped.endswith("]"):
                try:
                    parsed = json.loads(v_stripped)
                    if isinstance(parsed, list):
                        return [str(o).strip().rstrip("/") for o in parsed if str(o).strip()]
                except (json.JSONDecodeError, ValueError):
                    pass
            return [o.strip().rstrip("/") for o in v.split(",") if o.strip()]
        if isinstance(v, list):
            return [str(o).strip().rstrip("/") for o in v if str(o).strip()]
        return v

    ALLOWED_HOSTS: Annotated[List[str], NoDecode] = ["localhost", "127.0.0.1", "testserver"]

    @field_validator("ALLOWED_HOSTS", mode="before")
    @classmethod
    def parse_allowed_hosts(cls, v: Union[str, List[str]]) -> List[str]:
        if isinstance(v, str):
            v_stripped = v.strip()
            if v_stripped.startswith("[") and v_stripped.endswith("]"):
                try:
                    parsed = json.loads(v_stripped)
                    if isinstance(parsed, list):
                        return [str(o).strip() for o in parsed if str(o).strip()]
                except (json.JSONDecodeError, ValueError):
                    pass
            return [o.strip() for o in v.split(",") if o.strip()]
        if isinstance(v, list):
            return [str(o).strip() for o in v if str(o).strip()]
        return v

    # LLM Key Pools (comma-separated strings)
    GEMINI_API_KEYS: str = ""
    GROQ_API_KEYS: str = ""

    # Telegram Bot
    TELEGRAM_BOT_TOKEN: str = ""
    TELEGRAM_WEBHOOK_SECRET: Optional[str] = None
    TELEGRAM_BOT_USERNAME: str = "RezekifyBot"

    # Security & Encryption
    ENCRYPTION_KEY: Optional[str] = None
    GATEWAY_SECRET: str = ""
    ADMIN_EMAILS: Annotated[List[str], NoDecode] = []

    @field_validator("ADMIN_EMAILS", mode="before")
    @classmethod
    def parse_admin_emails(cls, v: Union[str, List[str], None]) -> List[str]:
        if v is None:
            return []
        if isinstance(v, str):
            v_stripped = v.strip()
            if not v_stripped:
                return []
            if v_stripped.startswith("[") and v_stripped.endswith("]"):
                try:
                    parsed = json.loads(v_stripped)
                    if isinstance(parsed, list):
                        return [str(e).strip().lower() for e in parsed if str(e).strip()]
                except (json.JSONDecodeError, ValueError):
                    pass
            return [e.strip().lower() for e in v.split(",") if e.strip()]
        if isinstance(v, list):
            return [str(e).strip().lower() for e in v if str(e).strip()]
        return v

    # Google OAuth 2.0 (Authorization Code + PKCE)
    GOOGLE_CLIENT_ID: str = ""
    GOOGLE_CLIENT_SECRET: str = ""
    GOOGLE_REDIRECT_URI: str = ""
    FRONTEND_URL: str = "http://localhost:3000"

    @property
    def google_oauth_enabled(self) -> bool:
        return bool(self.GOOGLE_CLIENT_ID.strip() and self.GOOGLE_CLIENT_SECRET.strip())

    @property
    def resolved_frontend_url(self) -> str:
        return self.FRONTEND_URL.strip().rstrip("/") or "http://localhost:3000"

    @property
    def resolved_google_redirect_uri(self) -> str:
        return self.GOOGLE_REDIRECT_URI.strip() or f"{self.resolved_frontend_url}/api/v1/auth/google/callback"

    # SMTP Email Configuration
    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USER: Optional[str] = None
    SMTP_PASSWORD: Optional[str] = None
    SMTP_FROM_EMAIL: Optional[str] = None
    SMTP_FROM_NAME: str = "Rezekify Security"
    SMTP_TLS: bool = True

    @model_validator(mode="after")
    def validate_production_secrets(self) -> "Settings":
        # ponytail: validates against development default; upgrade to entropy/min-length checks if needed.
        if self.ENVIRONMENT.lower() == "production":
            secret = self.SECRET_KEY.strip() if self.SECRET_KEY else ""
            if not secret or secret == DEFAULT_DEV_SECRET:
                raise ValueError(
                    "SECRET_KEY must be securely set in production and cannot use the development default."
                )
        if self.ENCRYPTION_KEY and self.ENCRYPTION_KEY.strip():
            try:
                Fernet(self.ENCRYPTION_KEY.strip().encode("utf-8"))
            except Exception as exc:
                raise ValueError(
                    "ENCRYPTION_KEY must be a valid base64-encoded 32-byte Fernet key."
                ) from exc
        return self

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
