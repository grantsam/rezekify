"""Google OAuth 2.0 (Authorization Code + PKCE S256) helpers and OIDC ID token validation."""

import base64
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import secrets
import time
from typing import Any
from urllib.parse import urlencode

import httpx
from jose import JWTError, jwt

from rezekify.core.config import settings

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_ISSUERS = {"https://accounts.google.com", "accounts.google.com"}
OAUTH_TX_COOKIE_NAME = "oauth_google_tx"
OAUTH_TX_TTL_SECONDS = 600


class GoogleOAuthError(Exception):
    """Domain error carrying a safe redirect error code for Google OAuth flows."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class GoogleIdentity:
    """Validated identity claims extracted from Google's OIDC ID token."""

    sub: str
    email: str
    full_name: str
    email_verified: bool


def build_pkce_pair() -> tuple[str, str]:
    """Generates a PKCE code_verifier and matching S256 unpadded base64url code_challenge."""
    code_verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
    code_challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return code_verifier, code_challenge


def create_oauth_tx_token(state: str, code_verifier: str, nonce: str) -> str:
    """Creates a short-lived signed JWT encapsulating OAuth transaction state."""
    expire = datetime.now(timezone.utc) + timedelta(seconds=OAUTH_TX_TTL_SECONDS)
    payload = {
        "type": "google_oauth_tx",
        "state": state,
        "code_verifier": code_verifier,
        "nonce": nonce,
        "exp": expire,
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def verify_oauth_tx_token(token: str) -> dict[str, str]:
    """Verifies and extracts signed OAuth transaction claims or raises GoogleOAuthError('invalid_state')."""
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except (JWTError, TypeError, ValueError) as exc:
        raise GoogleOAuthError("invalid_state") from exc

    if payload.get("type") != "google_oauth_tx":
        raise GoogleOAuthError("invalid_state")

    extracted: dict[str, str] = {}
    for field in ("state", "code_verifier", "nonce"):
        value = payload.get(field)
        if not isinstance(value, str) or not value:
            raise GoogleOAuthError("invalid_state")
        extracted[field] = value
    return extracted


def build_google_authorize_url(state: str, nonce: str, code_challenge: str) -> str:
    """Builds the Google OAuth 2.0 authorization endpoint URL with PKCE S256 parameters."""
    params = urlencode(
        {
            "client_id": settings.GOOGLE_CLIENT_ID.strip(),
            "redirect_uri": settings.resolved_google_redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "nonce": nonce,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
            "prompt": "select_account",
        }
    )
    return f"{GOOGLE_AUTH_URL}?{params}"


def _decode_jwt_payload(id_token: str) -> dict[str, Any]:
    parts = id_token.split(".")
    if len(parts) != 3 or not parts[1]:
        raise GoogleOAuthError("oauth_failed")
    segment = parts[1]
    padded = segment + ("=" * ((-len(segment)) % 4))
    try:
        decoded = base64.urlsafe_b64decode(padded.encode("ascii"))
        claims = json.loads(decoded.decode("utf-8"))
    except Exception as exc:
        raise GoogleOAuthError("oauth_failed") from exc
    if not isinstance(claims, dict):
        raise GoogleOAuthError("oauth_failed")
    return claims


def _derive_full_name(claims: dict[str, Any], email: str) -> str:
    local_part = email.split("@", 1)[0]
    for raw in (claims.get("name"), claims.get("given_name"), local_part):
        if isinstance(raw, str):
            cleaned = raw.strip()[:100]
            if len(cleaned) >= 2:
                return cleaned
    return "Pengguna Google"


def parse_and_validate_id_token(id_token: str, expected_nonce: str, expected_client_id: str) -> GoogleIdentity:
    """Validates Google OIDC ID token claims and returns a normalized GoogleIdentity."""
    # ponytail: relies on direct TLS response from Google token endpoint per OIDC Core 3.1.3.7; upgrade to Google JWKS signature verification if accepting client-supplied ID tokens.
    claims = _decode_jwt_payload(id_token)

    iss = claims.get("iss")
    if not isinstance(iss, str) or iss not in GOOGLE_ISSUERS:
        raise GoogleOAuthError("oauth_failed")

    aud = claims.get("aud")
    if not isinstance(aud, str) or aud != expected_client_id:
        raise GoogleOAuthError("oauth_failed")

    exp = claims.get("exp")
    if not isinstance(exp, (int, float)) or isinstance(exp, bool) or not (exp > time.time()):
        raise GoogleOAuthError("oauth_failed")

    nonce = claims.get("nonce")
    if not isinstance(nonce, str) or not hmac.compare_digest(nonce.encode("utf-8"), expected_nonce.encode("utf-8")):
        raise GoogleOAuthError("invalid_state")

    sub = claims.get("sub")
    email = claims.get("email")
    if not isinstance(sub, str) or not sub.strip() or not isinstance(email, str) or not email.strip():
        raise GoogleOAuthError("oauth_failed")

    if claims.get("email_verified") is not True:
        raise GoogleOAuthError("unverified_email")

    cleaned_email = email.strip().lower()
    return GoogleIdentity(
        sub=sub.strip(),
        email=cleaned_email,
        full_name=_derive_full_name(claims, cleaned_email),
        email_verified=True,
    )


async def exchange_code_for_identity(code: str, code_verifier: str, expected_nonce: str) -> GoogleIdentity:
    """Exchanges an authorization code at Google's token endpoint and validates the returned ID token."""
    client_id = settings.GOOGLE_CLIENT_ID.strip()
    token_data = {
        "code": code,
        "client_id": client_id,
        "client_secret": settings.GOOGLE_CLIENT_SECRET.strip(),
        "redirect_uri": settings.resolved_google_redirect_uri,
        "grant_type": "authorization_code",
        "code_verifier": code_verifier,
    }
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(GOOGLE_TOKEN_URL, data=token_data)
    except httpx.HTTPError as exc:
        raise GoogleOAuthError("oauth_failed") from exc

    if response.status_code >= 400:
        raise GoogleOAuthError("oauth_failed")

    try:
        payload = response.json()
    except ValueError as exc:
        raise GoogleOAuthError("oauth_failed") from exc

    id_token = payload.get("id_token") if isinstance(payload, dict) else None
    if not isinstance(id_token, str) or not id_token:
        raise GoogleOAuthError("oauth_failed")

    return parse_and_validate_id_token(
        id_token=id_token,
        expected_nonce=expected_nonce,
        expected_client_id=client_id,
    )
