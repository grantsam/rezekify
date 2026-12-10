"""FastAPI dependencies for database session and JWT authentication."""

from typing import Any, Optional
from uuid import UUID
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from jose import JWTError, jwt
from sqlalchemy.orm import Session

from rezekify.agent.key_pool import RotaryKeyPool
from rezekify.core.config import settings
from rezekify.db.models import User
from rezekify.db.session import get_db

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login")

_gemini_key_pool: Optional[RotaryKeyPool] = None


def get_gemini_key_pool() -> RotaryKeyPool:
    """Returns application-level singleton RotaryKeyPool for Gemini API keys.

    Preserves key rotation state and rate-limit cooldown across requests.
    """
    global _gemini_key_pool
    if _gemini_key_pool is None:
        _gemini_key_pool = RotaryKeyPool.from_env("GEMINI_API_KEYS")
    return _gemini_key_pool


def reset_gemini_key_pool() -> None:
    """Resets singleton instance for test isolation."""
    global _gemini_key_pool
    _gemini_key_pool = None


def extract_token_version(payload: dict[str, Any]) -> int:
    """Parses JWT 'tv' claim safely; defaults None to 0 for legacy tokens and rejects invalid types."""
    token_tv = payload.get("tv")
    if token_tv is None:
        return 0
    if isinstance(token_tv, bool) or not isinstance(token_tv, (int, str)):
        raise ValueError("Invalid token version type")
    return int(token_tv)


def get_current_user(
    token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)
) -> User:
    """Validates JWT access token and retrieves current authenticated user."""
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Sesi Anda tidak valid atau telah berakhir. Silakan masuk kembali.",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(
            token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM]
        )
        token_type = payload.get("type")
        if token_type != "access":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Jenis token akses tidak valid. Silakan masuk kembali.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        user_id_str: str = payload.get("sub")
        if user_id_str is None:
            raise credentials_exception
        user_id = UUID(user_id_str)
        token_tv_int = extract_token_version(payload)
    except HTTPException:
        raise
    except (JWTError, ValueError, TypeError):
        raise credentials_exception

    user = db.query(User).filter_by(id=user_id).populate_existing().first()
    if user is None or token_tv_int != int(user.token_version or 0):
        raise credentials_exception
    return user


def require_admin(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> User:
    """Enforces administrator privileges using live database state."""
    fresh_user = db.query(User).filter_by(id=current_user.id).populate_existing().first()
    if fresh_user is None or not bool(fresh_user.is_admin):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akses ditolak. Halaman ini hanya tersedia untuk administrator.",
        )
    return fresh_user
