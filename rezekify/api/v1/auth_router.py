"""Authentication Router."""

import hmac
import secrets
from typing import Optional
from uuid import UUID
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from jose import JWTError, jwt
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy.orm import Session

from rezekify.api.deps import extract_token_version, get_current_user, get_db
from rezekify.core.config import settings
from rezekify.core.rate_limit import RateLimiter
from rezekify.core.security import create_access_token, create_refresh_token, verify_password
from rezekify.db.models import User
from rezekify.services.auth import AuthService
from rezekify.services.google_oauth import (
    OAUTH_TX_COOKIE_NAME,
    OAUTH_TX_TTL_SECONDS,
    GoogleOAuthError,
    build_google_authorize_url,
    build_pkce_pair,
    create_oauth_tx_token,
    exchange_code_for_identity,
    verify_oauth_tx_token,
)

auth_router = APIRouter()
auth_limiter = RateLimiter(max_requests=10, window_seconds=60)


def set_refresh_cookie(response: Response, refresh_token: str) -> None:
    response.set_cookie(
        key="refresh_token",
        value=refresh_token,
        httponly=True,
        samesite=settings.COOKIE_SAMESITE,
        secure=settings.COOKIE_SECURE,
        path="/api/v1/auth",
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 86400,
    )


def clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        key="refresh_token",
        path="/api/v1/auth",
        httponly=True,
        samesite=settings.COOKIE_SAMESITE,
        secure=settings.COOKIE_SECURE,
    )


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=72, description="Password must be between 8 and 72 characters.")
    full_name: str = Field(min_length=2, max_length=100, description="Full name between 2 and 100 characters.")

    model_config = ConfigDict(str_strip_whitespace=True)


class LoginRequest(BaseModel):
    email: str
    password: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserResponse(BaseModel):
    id: UUID
    email: str
    full_name: str
    telegram_chat_id: Optional[int] = None
    is_admin: bool = False

    model_config = ConfigDict(from_attributes=True)


class RegisterResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserResponse


class TelegramPairingCodeResponse(BaseModel):
    pairing_code: str


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    email: EmailStr
    otp_code: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")
    new_password: str = Field(min_length=8, max_length=72)


class MessageResponse(BaseModel):
    message: str


class AuthProvidersResponse(BaseModel):
    google_enabled: bool


def _clear_oauth_tx_cookie(response: Response) -> None:
    response.delete_cookie(
        key=OAUTH_TX_COOKIE_NAME,
        path="/api/v1/auth/google",
        httponly=True,
        samesite="lax",
        secure=settings.COOKIE_SECURE,
    )


def _oauth_error_redirect(code: str) -> RedirectResponse:
    response = RedirectResponse(
        url=f"{settings.resolved_frontend_url}/login?oauth_error={code}",
        status_code=302,
        headers={"Cache-Control": "no-store"},
    )
    _clear_oauth_tx_cookie(response)
    return response


def _build_token_claims(user: User) -> dict[str, object]:
    """Builds JWT claims binding tokens to the user's current token_version."""
    return {"sub": str(user.id), "email": user.email, "tv": int(user.token_version or 0)}


@auth_router.post("/register", response_model=RegisterResponse, dependencies=[Depends(auth_limiter)])
def register(req: RegisterRequest, response: Response, db: Session = Depends(get_db)):
    """Registers a new user and sets HttpOnly refresh cookie."""
    auth = AuthService(db)
    try:
        user = auth.register(email=req.email, password=req.password, full_name=req.full_name)
        claims = _build_token_claims(user)
        access_token = create_access_token(claims)
        refresh_token = create_refresh_token(claims)
        set_refresh_cookie(response, refresh_token)
        return RegisterResponse(
            access_token=access_token,
            user=UserResponse(
                id=user.id,
                email=user.email,
                full_name=user.full_name,
                telegram_chat_id=user.telegram_chat_id,
                is_admin=bool(user.is_admin),
            ),
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@auth_router.post("/login", response_model=TokenResponse, dependencies=[Depends(auth_limiter)])
def login(req: LoginRequest, response: Response, db: Session = Depends(get_db)):
    """Authenticates credentials, returns access token, and sets HttpOnly refresh cookie."""
    try:
        user = db.query(User).filter_by(email=req.email.lower().strip()).first()
        if not user or not verify_password(req.password, user.password_hash):
            raise ValueError("Email atau kata sandi salah. Periksa kembali lalu coba masuk lagi.")
        claims = _build_token_claims(user)
        access_token = create_access_token(claims)
        refresh_token = create_refresh_token(claims)
        set_refresh_cookie(response, refresh_token)
        return TokenResponse(access_token=access_token)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(e))


@auth_router.post("/refresh", response_model=TokenResponse, dependencies=[Depends(auth_limiter)])
def refresh_token_endpoint(request: Request, response: Response, db: Session = Depends(get_db)):
    """Rotates access token and refresh token cookie."""
    token = request.cookies.get("refresh_token")
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sesi Anda telah berakhir. Silakan masuk kembali.")

    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
        if payload.get("type") != "refresh":
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token sesi tidak valid. Silakan masuk kembali.")
        user_id_str = payload.get("sub")
        if not isinstance(user_id_str, str) or not user_id_str:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token sesi tidak valid. Silakan masuk kembali.")
        user_id = UUID(user_id_str)
        token_tv_int = extract_token_version(payload)
    except HTTPException:
        raise
    except (JWTError, ValueError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesi Anda tidak valid atau telah berakhir. Silakan masuk kembali.",
        )

    user = db.query(User).filter_by(id=user_id).populate_existing().first()
    if not user or token_tv_int != int(user.token_version or 0):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesi Anda tidak valid atau telah berakhir. Silakan masuk kembali.",
        )

    claims = _build_token_claims(user)
    new_access_token = create_access_token(claims)
    new_refresh_token = create_refresh_token(claims)
    set_refresh_cookie(response, new_refresh_token)

    return TokenResponse(access_token=new_access_token)


@auth_router.post("/logout")
def logout_endpoint(response: Response):
    """Clears refresh token cookie."""
    clear_refresh_cookie(response)
    return {"message": "Berhasil keluar dari akun."}


@auth_router.get("/me", response_model=UserResponse)
def get_me(current_user: User = Depends(get_current_user)):
    """Returns currently authenticated user profile."""
    return UserResponse(
        id=current_user.id,
        email=current_user.email,
        full_name=current_user.full_name,
        telegram_chat_id=current_user.telegram_chat_id,
        is_admin=bool(current_user.is_admin),
    )


@auth_router.post("/telegram-pairing-code", response_model=TelegramPairingCodeResponse)
def create_telegram_pairing_code(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Generates an expiring Telegram OTP pairing code."""
    auth = AuthService(db)
    code = auth.generate_telegram_pairing_code(user_id=current_user.id)
    return TelegramPairingCodeResponse(pairing_code=code)


@auth_router.post("/forgot-password", response_model=MessageResponse, dependencies=[Depends(auth_limiter)])
def forgot_password_endpoint(
    req: ForgotPasswordRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    auth = AuthService(db)
    auth.request_password_reset(req.email, background_tasks=background_tasks)
    return MessageResponse(message="Jika email terdaftar, kode verifikasi 6-digit telah dikirim ke kotak masuk Anda.")


@auth_router.post("/reset-password", response_model=MessageResponse, dependencies=[Depends(auth_limiter)])
def reset_password_endpoint(req: ResetPasswordRequest, db: Session = Depends(get_db)):
    auth = AuthService(db)
    try:
        auth.reset_password_with_otp(req.email, req.otp_code, req.new_password)
        return MessageResponse(message="Kata sandi Anda berhasil diperbarui. Silakan masuk menggunakan kata sandi baru.")
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@auth_router.get("/providers", response_model=AuthProvidersResponse)
def get_auth_providers():
    """Returns enabled external authentication providers."""
    return AuthProvidersResponse(google_enabled=settings.google_oauth_enabled)


@auth_router.get("/google/start", dependencies=[Depends(auth_limiter)])
def google_oauth_start():
    """Initiates Google OAuth 2.0 Authorization Code + PKCE flow."""
    if not settings.google_oauth_enabled:
        return RedirectResponse(
            url=f"{settings.resolved_frontend_url}/login?oauth_error=google_not_configured",
            status_code=302,
            headers={"Cache-Control": "no-store"},
        )

    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    code_verifier, code_challenge = build_pkce_pair()
    tx_token = create_oauth_tx_token(state=state, code_verifier=code_verifier, nonce=nonce)
    authorize_url = build_google_authorize_url(state=state, nonce=nonce, code_challenge=code_challenge)

    response = RedirectResponse(
        url=authorize_url,
        status_code=302,
        headers={"Cache-Control": "no-store"},
    )
    response.set_cookie(
        key=OAUTH_TX_COOKIE_NAME,
        value=tx_token,
        httponly=True,
        samesite="lax",
        secure=settings.COOKIE_SECURE,
        path="/api/v1/auth/google",
        max_age=OAUTH_TX_TTL_SECONDS,
    )
    return response


@auth_router.get("/google/callback", dependencies=[Depends(auth_limiter)])
async def google_oauth_callback(
    request: Request,
    db: Session = Depends(get_db),
    code: Optional[str] = Query(default=None),
    state: Optional[str] = Query(default=None),
    error: Optional[str] = Query(default=None),
):
    """Completes Google OAuth 2.0 PKCE flow and issues HttpOnly refresh cookie."""
    if not settings.google_oauth_enabled:
        return _oauth_error_redirect("google_not_configured")

    if error:
        return _oauth_error_redirect("cancelled" if error == "access_denied" else "oauth_failed")

    tx_cookie = request.cookies.get(OAUTH_TX_COOKIE_NAME)
    if not code or not state or not tx_cookie:
        return _oauth_error_redirect("invalid_state")

    try:
        tx = verify_oauth_tx_token(tx_cookie)
        if not hmac.compare_digest(tx["state"].encode("utf-8"), state.encode("utf-8")):
            return _oauth_error_redirect("invalid_state")

        identity = await exchange_code_for_identity(
            code=code,
            code_verifier=tx["code_verifier"],
            expected_nonce=tx["nonce"],
        )
        user = AuthService(db).authenticate_google_user(
            google_sub=identity.sub,
            email=identity.email,
            full_name=identity.full_name,
            email_verified=identity.email_verified,
        )
    except GoogleOAuthError as exc:
        return _oauth_error_redirect(exc.code)

    refresh_token = create_refresh_token(_build_token_claims(user))
    response = RedirectResponse(
        url=f"{settings.resolved_frontend_url}/login?oauth=google_success",
        status_code=302,
        headers={"Cache-Control": "no-store"},
    )
    set_refresh_cookie(response, refresh_token)
    _clear_oauth_tx_cookie(response)
    return response

