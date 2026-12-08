"""Tests for Google OAuth 2.0 (Authorization Code + PKCE S256) flow."""

import base64
import hashlib
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.testclient import TestClient
from jose import jwt
from sqlalchemy.exc import IntegrityError

from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.core.config import settings
from rezekify.core.security import hash_password, verify_password
from rezekify.db.models import User
from rezekify.services.auth import AuthService
from rezekify.services.google_oauth import (
    GOOGLE_AUTH_URL,
    OAUTH_TX_COOKIE_NAME,
    GoogleOAuthError,
    build_pkce_pair,
    parse_and_validate_id_token,
)
from tests.test_api_endpoints import override_get_db

client = TestClient(app, raise_server_exceptions=False)


@pytest.fixture(autouse=True)
def override_db(db_session):
    def _get_db():
        yield db_session

    app.dependency_overrides[get_db] = _get_db
    client.cookies.clear()
    yield
    client.cookies.clear()
    app.dependency_overrides[get_db] = override_get_db


def _make_fake_id_token(claims: dict) -> str:
    header = base64.urlsafe_b64encode(json.dumps({"alg": "RS256", "typ": "JWT"}).encode()).rstrip(b"=").decode()
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=").decode()
    return f"{header}.{payload}.fake-signature"


def _enable_google_settings(monkeypatch):
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "test-google-client-id.apps.googleusercontent.com")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "test-google-client-secret")
    monkeypatch.setattr(settings, "GOOGLE_REDIRECT_URI", "http://localhost:3000/api/v1/auth/google/callback")
    monkeypatch.setattr(settings, "FRONTEND_URL", "http://localhost:3000")


def _disable_google_settings(monkeypatch):
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "")
    monkeypatch.setattr(settings, "GOOGLE_REDIRECT_URI", "")
    monkeypatch.setattr(settings, "FRONTEND_URL", "http://localhost:3000")


def _mock_google_token_exchange(claims: dict, status_code: int = 200, payload_override: dict | None = None):
    token_body = payload_override if payload_override is not None else {
        "access_token": "google-access-token",
        "id_token": _make_fake_id_token(claims),
        "token_type": "Bearer",
    }
    response = SimpleNamespace(
        status_code=status_code,
        json=lambda: token_body,
    )
    mock_client_instance = AsyncMock()
    mock_client_instance.post = AsyncMock(return_value=response)
    mock_client_instance.__aenter__ = AsyncMock(return_value=mock_client_instance)
    mock_client_instance.__aexit__ = AsyncMock(return_value=False)
    return mock_client_instance


def _start_oauth_flow():
    start_resp = client.get("/api/v1/auth/google/start", follow_redirects=False)
    assert start_resp.status_code == 302
    location = start_resp.headers["location"]
    parsed = urlparse(location)
    params = parse_qs(parsed.query)
    tx_cookie = start_resp.cookies.get(OAUTH_TX_COOKIE_NAME)
    assert tx_cookie is not None
    tx_claims = jwt.decode(tx_cookie, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    return start_resp, params, tx_cookie, tx_claims


def test_verify_password_returns_false_for_none_or_empty():
    assert verify_password("Secret123!", None) is False
    assert verify_password("Secret123!", "") is False


def test_providers_endpoint_disabled_and_enabled(monkeypatch):
    _disable_google_settings(monkeypatch)
    resp_disabled = client.get("/api/v1/auth/providers")
    assert resp_disabled.status_code == 200
    assert resp_disabled.json() == {"google_enabled": False}

    _enable_google_settings(monkeypatch)
    resp_enabled = client.get("/api/v1/auth/providers")
    assert resp_enabled.status_code == 200
    assert resp_enabled.json() == {"google_enabled": True}


def test_google_start_when_disabled_redirects_with_error(monkeypatch):
    _disable_google_settings(monkeypatch)
    resp = client.get("/api/v1/auth/google/start", follow_redirects=False)
    assert resp.status_code == 302
    assert resp.headers["location"] == "http://localhost:3000/login?oauth_error=google_not_configured"
    assert resp.headers.get("cache-control") == "no-store"
    assert OAUTH_TX_COOKIE_NAME not in resp.cookies


def test_google_start_sets_pkce_s256_and_signed_tx_cookie(monkeypatch):
    _enable_google_settings(monkeypatch)
    start_resp, params, _, tx_claims = _start_oauth_flow()

    assert start_resp.headers["location"].startswith(GOOGLE_AUTH_URL)
    assert start_resp.headers.get("cache-control") == "no-store"
    assert params["client_id"] == ["test-google-client-id.apps.googleusercontent.com"]
    assert params["redirect_uri"] == ["http://localhost:3000/api/v1/auth/google/callback"]
    assert params["response_type"] == ["code"]
    assert params["scope"] == ["openid email profile"]
    assert params["code_challenge_method"] == ["S256"]
    assert params["prompt"] == ["select_account"]

    # Verify S256 challenge matches verifier stored inside signed tx cookie
    expected_digest = hashlib.sha256(tx_claims["code_verifier"].encode("ascii")).digest()
    expected_challenge = base64.urlsafe_b64encode(expected_digest).rstrip(b"=").decode("ascii")
    assert params["code_challenge"] == [expected_challenge]
    assert params["state"] == [tx_claims["state"]]
    assert params["nonce"] == [tx_claims["nonce"]]
    assert tx_claims["type"] == "google_oauth_tx"

    set_cookie_header = start_resp.headers.get("set-cookie", "")
    assert "HttpOnly" in set_cookie_header
    assert "SameSite=lax" in set_cookie_header or "samesite=lax" in set_cookie_header.lower()
    assert "Path=/api/v1/auth/google" in set_cookie_header


def test_google_callback_when_disabled_redirects_and_clears_cookie(monkeypatch):
    _disable_google_settings(monkeypatch)
    client.cookies.set(OAUTH_TX_COOKIE_NAME, "stale-cookie")
    resp = client.get("/api/v1/auth/google/callback?code=abc&state=xyz", follow_redirects=False)
    assert resp.status_code == 302
    assert resp.headers["location"] == "http://localhost:3000/login?oauth_error=google_not_configured"
    assert resp.headers.get("cache-control") == "no-store"
    set_cookie = resp.headers.get("set-cookie", "")
    assert f"{OAUTH_TX_COOKIE_NAME}=" in set_cookie
    assert "Max-Age=0" in set_cookie or "expires=" in set_cookie.lower()


@pytest.mark.parametrize(
    "query,expected_error",
    [
        ("?error=access_denied&state=abc", "cancelled"),
        ("?error=server_error&state=abc", "oauth_failed"),
        ("?state=only-state", "invalid_state"),
        ("?code=only-code", "invalid_state"),
    ],
)
def test_google_callback_error_and_missing_params(monkeypatch, query, expected_error):
    _enable_google_settings(monkeypatch)
    client.cookies.set(OAUTH_TX_COOKIE_NAME, "some-tx")
    resp = client.get(f"/api/v1/auth/google/callback{query}", follow_redirects=False)
    assert resp.status_code == 302
    assert resp.headers["location"] == f"http://localhost:3000/login?oauth_error={expected_error}"
    assert resp.headers.get("cache-control") == "no-store"
    assert f"{OAUTH_TX_COOKIE_NAME}=" in resp.headers.get("set-cookie", "")


def test_google_callback_rejects_missing_tampered_and_expired_tx_cookie(monkeypatch):
    _enable_google_settings(monkeypatch)
    _, params, tx_cookie, tx_claims = _start_oauth_flow()

    # 1. Missing tx cookie
    client.cookies.clear()
    resp_missing = client.get(
        f"/api/v1/auth/google/callback?code=abc&state={params['state'][0]}",
        follow_redirects=False,
    )
    assert resp_missing.status_code == 302
    assert resp_missing.headers["location"] == "http://localhost:3000/login?oauth_error=invalid_state"

    # 2. Tampered state
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)
    resp_tampered = client.get(
        "/api/v1/auth/google/callback?code=abc&state=tampered-state",
        follow_redirects=False,
    )
    assert resp_tampered.status_code == 302
    assert resp_tampered.headers["location"] == "http://localhost:3000/login?oauth_error=invalid_state"

    # 3. Expired tx cookie
    expired_tx = jwt.encode(
        {
            "type": "google_oauth_tx",
            "state": tx_claims["state"],
            "code_verifier": tx_claims["code_verifier"],
            "nonce": tx_claims["nonce"],
            "exp": int(time.time()) - 10,
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )
    client.cookies.set(OAUTH_TX_COOKIE_NAME, expired_tx)
    resp_expired = client.get(
        f"/api/v1/auth/google/callback?code=abc&state={params['state'][0]}",
        follow_redirects=False,
    )
    assert resp_expired.status_code == 302
    assert resp_expired.headers["location"] == "http://localhost:3000/login?oauth_error=invalid_state"


def test_google_callback_rejects_wrong_nonce_wrong_aud_unverified_email_and_token_http_500(monkeypatch):
    _enable_google_settings(monkeypatch)
    _, params, tx_cookie, tx_claims = _start_oauth_flow()
    base_claims = {
        "iss": "https://accounts.google.com",
        "aud": settings.GOOGLE_CLIENT_ID,
        "exp": int(time.time()) + 300,
        "nonce": tx_claims["nonce"],
        "sub": "google-sub-1",
        "email": "user@example.com",
        "email_verified": True,
        "name": "Pengguna Uji",
    }

    # 1. Wrong nonce -> invalid_state
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)
    wrong_nonce_client = _mock_google_token_exchange({**base_claims, "nonce": "wrong-nonce"})
    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=wrong_nonce_client):
        resp_nonce = client.get(
            f"/api/v1/auth/google/callback?code=abc&state={params['state'][0]}",
            follow_redirects=False,
        )
    assert resp_nonce.status_code == 302
    assert resp_nonce.headers["location"] == "http://localhost:3000/login?oauth_error=invalid_state"

    # 2. Wrong audience -> oauth_failed
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)
    wrong_aud_client = _mock_google_token_exchange({**base_claims, "aud": "other-client-id"})
    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=wrong_aud_client):
        resp_aud = client.get(
            f"/api/v1/auth/google/callback?code=abc&state={params['state'][0]}",
            follow_redirects=False,
        )
    assert resp_aud.status_code == 302
    assert resp_aud.headers["location"] == "http://localhost:3000/login?oauth_error=oauth_failed"

    # 3. Unverified email -> unverified_email
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)
    unverified_client = _mock_google_token_exchange({**base_claims, "email_verified": False})
    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=unverified_client):
        resp_unverified = client.get(
            f"/api/v1/auth/google/callback?code=abc&state={params['state'][0]}",
            follow_redirects=False,
        )
    assert resp_unverified.status_code == 302
    assert resp_unverified.headers["location"] == "http://localhost:3000/login?oauth_error=unverified_email"

    # 4. Token endpoint HTTP 500 -> oauth_failed
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)
    error_500_client = _mock_google_token_exchange(base_claims, status_code=500, payload_override={"error": "server_error"})
    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=error_500_client):
        resp_500 = client.get(
            f"/api/v1/auth/google/callback?code=abc&state={params['state'][0]}",
            follow_redirects=False,
        )
    assert resp_500.status_code == 302
    assert resp_500.headers["location"] == "http://localhost:3000/login?oauth_error=oauth_failed"


def test_google_callback_network_error_and_missing_id_token(monkeypatch):
    _enable_google_settings(monkeypatch)
    _, params, tx_cookie, _ = _start_oauth_flow()

    # Network error
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)
    failing_client = AsyncMock()
    failing_client.post = AsyncMock(side_effect=httpx.ConnectError("network down"))
    failing_client.__aenter__ = AsyncMock(return_value=failing_client)
    failing_client.__aexit__ = AsyncMock(return_value=False)
    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=failing_client):
        resp_net = client.get(
            f"/api/v1/auth/google/callback?code=abc&state={params['state'][0]}",
            follow_redirects=False,
        )
    assert resp_net.status_code == 302
    assert resp_net.headers["location"] == "http://localhost:3000/login?oauth_error=oauth_failed"

    # Missing id_token in 200 payload
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)
    no_id_client = _mock_google_token_exchange({}, status_code=200, payload_override={"access_token": "x"})
    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=no_id_client):
        resp_no_id = client.get(
            f"/api/v1/auth/google/callback?code=abc&state={params['state'][0]}",
            follow_redirects=False,
        )
    assert resp_no_id.status_code == 302
    assert resp_no_id.headers["location"] == "http://localhost:3000/login?oauth_error=oauth_failed"


def test_google_oauth_new_user_creates_null_password_and_issues_working_refresh_flow(monkeypatch, db_session):
    _enable_google_settings(monkeypatch)
    _, params, tx_cookie, tx_claims = _start_oauth_flow()

    claims = {
        "iss": "accounts.google.com",
        "aud": settings.GOOGLE_CLIENT_ID,
        "exp": int(time.time()) + 300,
        "nonce": tx_claims["nonce"],
        "sub": "google-sub-new-001",
        "email": "Sari.Dewi@Example.com",
        "email_verified": True,
        "name": "Sari Dewi",
    }
    mock_client = _mock_google_token_exchange(claims)
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)

    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=mock_client):
        cb_resp = client.get(
            f"/api/v1/auth/google/callback?code=valid-code&state={params['state'][0]}",
            follow_redirects=False,
        )

    assert cb_resp.status_code == 302
    assert cb_resp.headers["location"] == "http://localhost:3000/login?oauth=google_success"
    assert cb_resp.headers.get("cache-control") == "no-store"

    # Verify token exchange sent PKCE code_verifier
    post_kwargs = mock_client.post.call_args.kwargs
    assert post_kwargs["data"]["code_verifier"] == tx_claims["code_verifier"]
    assert post_kwargs["data"]["code"] == "valid-code"

    # Verify oauth_google_tx cookie was cleared and refresh_token cookie was set
    set_cookies_str = "\n".join(cb_resp.headers.get_list("set-cookie"))
    assert f"{OAUTH_TX_COOKIE_NAME}=" in set_cookies_str
    refresh_cookie = cb_resp.cookies.get("refresh_token")
    assert refresh_cookie is not None

    # Verify DB user
    user = db_session.query(User).filter_by(email="sari.dewi@example.com").one()
    assert user.password_hash is None
    assert user.google_sub == "google-sub-new-001"
    assert user.full_name == "Sari Dewi"

    # Refresh -> /me flow
    client.cookies.clear()
    client.cookies.set("refresh_token", refresh_cookie)
    refresh_resp = client.post("/api/v1/auth/refresh")
    assert refresh_resp.status_code == 200
    access_token = refresh_resp.json()["access_token"]

    me_resp = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {access_token}"})
    assert me_resp.status_code == 200
    assert me_resp.json()["email"] == "sari.dewi@example.com"
    assert me_resp.json()["full_name"] == "Sari Dewi"


def test_google_oauth_auto_links_existing_password_user_and_keeps_both_logins(monkeypatch, db_session):
    _enable_google_settings(monkeypatch)
    existing = User(
        email="existing@example.com",
        password_hash=hash_password("OriginalPass123!"),
        full_name="Existing User",
        google_sub=None,
    )
    db_session.add(existing)
    db_session.commit()
    db_session.refresh(existing)

    _, params, tx_cookie, tx_claims = _start_oauth_flow()
    claims = {
        "iss": "https://accounts.google.com",
        "aud": settings.GOOGLE_CLIENT_ID,
        "exp": int(time.time()) + 300,
        "nonce": tx_claims["nonce"],
        "sub": "google-sub-linked-1",
        "email": "Existing@Example.com",
        "email_verified": True,
        "name": "Existing Google Name",
    }
    mock_client = _mock_google_token_exchange(claims)
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)

    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=mock_client):
        cb_resp = client.get(
            f"/api/v1/auth/google/callback?code=link-code&state={params['state'][0]}",
            follow_redirects=False,
        )
    assert cb_resp.status_code == 302
    assert cb_resp.headers["location"] == "http://localhost:3000/login?oauth=google_success"

    db_session.refresh(existing)
    assert existing.google_sub == "google-sub-linked-1"
    assert existing.full_name == "Existing User"

    # Existing password login still works
    login_resp = client.post(
        "/api/v1/auth/login",
        json={"email": "existing@example.com", "password": "OriginalPass123!"},
    )
    assert login_resp.status_code == 200
    assert "access_token" in login_resp.json()

    # Subsequent Google login with same google_sub returns same user
    _, params2, tx_cookie2, tx_claims2 = _start_oauth_flow()
    mock_client2 = _mock_google_token_exchange({**claims, "nonce": tx_claims2["nonce"]})
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie2)
    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=mock_client2):
        cb_resp2 = client.get(
            f"/api/v1/auth/google/callback?code=link-code-2&state={params2['state'][0]}",
            follow_redirects=False,
        )
    assert cb_resp2.status_code == 302
    assert cb_resp2.headers["location"] == "http://localhost:3000/login?oauth=google_success"


def test_google_oauth_account_conflict_rejected(monkeypatch, db_session):
    _enable_google_settings(monkeypatch)
    existing = User(
        email="conflict@example.com",
        password_hash=None,
        full_name="Conflict User",
        google_sub="google-sub-original",
    )
    db_session.add(existing)
    db_session.commit()

    _, params, tx_cookie, tx_claims = _start_oauth_flow()
    claims = {
        "iss": "https://accounts.google.com",
        "aud": settings.GOOGLE_CLIENT_ID,
        "exp": int(time.time()) + 300,
        "nonce": tx_claims["nonce"],
        "sub": "google-sub-attacker",
        "email": "conflict@example.com",
        "email_verified": True,
        "name": "Attacker",
    }
    mock_client = _mock_google_token_exchange(claims)
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)

    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=mock_client):
        cb_resp = client.get(
            f"/api/v1/auth/google/callback?code=conflict-code&state={params['state'][0]}",
            follow_redirects=False,
        )
    assert cb_resp.status_code == 302
    assert cb_resp.headers["location"] == "http://localhost:3000/login?oauth_error=account_conflict"

    db_session.refresh(existing)
    assert existing.google_sub == "google-sub-original"


def test_google_only_user_password_login_returns_generic_401(db_session):
    user = User(
        email="googleonly@example.com",
        password_hash=None,
        full_name="Google Only",
        google_sub="google-only-sub",
    )
    db_session.add(user)
    db_session.commit()

    resp = client.post(
        "/api/v1/auth/login",
        json={"email": "googleonly@example.com", "password": "SomePassword123!"},
    )
    assert resp.status_code == 401
    assert resp.json()["detail"] == "Email atau kata sandi salah. Periksa kembali lalu coba masuk lagi."

    # Service-level login also preserves generic anti-enumeration ValueError
    with pytest.raises(ValueError, match="Email atau kata sandi salah"):
        AuthService(db_session).login("googleonly@example.com", "SomePassword123!")


@patch("rezekify.services.email.EmailService.send_password_reset_email", return_value=True)
def test_google_only_user_otp_reset_sets_password(mock_send, db_session):
    user = User(
        email="googleotp@example.com",
        password_hash=None,
        full_name="Google OTP",
        google_sub="google-otp-sub",
    )
    db_session.add(user)
    db_session.commit()

    forgot_resp = client.post("/api/v1/auth/forgot-password", json={"email": user.email})
    assert forgot_resp.status_code == 200
    assert mock_send.called
    otp_code = mock_send.call_args[0][1]

    reset_resp = client.post(
        "/api/v1/auth/reset-password",
        json={"email": user.email, "otp_code": otp_code, "new_password": "NewGooglePass123!"},
    )
    assert reset_resp.status_code == 200

    db_session.refresh(user)
    assert user.password_hash is not None
    assert verify_password("NewGooglePass123!", user.password_hash) is True

    login_resp = client.post(
        "/api/v1/auth/login",
        json={"email": user.email, "password": "NewGooglePass123!"},
    )
    assert login_resp.status_code == 200
    assert "access_token" in login_resp.json()


def test_parse_and_validate_id_token_edge_cases():
    # Expired token
    expired = _make_fake_id_token({
        "iss": "https://accounts.google.com",
        "aud": "cid",
        "exp": int(time.time()) - 5,
        "nonce": "n1",
        "sub": "s1",
        "email": "a@b.com",
        "email_verified": True,
    })
    with pytest.raises(GoogleOAuthError) as exc_exp:
        parse_and_validate_id_token(expired, expected_nonce="n1", expected_client_id="cid")
    assert exc_exp.value.code == "oauth_failed"

    # Invalid issuer
    bad_iss = _make_fake_id_token({
        "iss": "https://evil.example.com",
        "aud": "cid",
        "exp": int(time.time()) + 60,
        "nonce": "n1",
        "sub": "s1",
        "email": "a@b.com",
        "email_verified": True,
    })
    with pytest.raises(GoogleOAuthError) as exc_iss:
        parse_and_validate_id_token(bad_iss, expected_nonce="n1", expected_client_id="cid")
    assert exc_iss.value.code == "oauth_failed"

    # Name fallback from email local part and short 1-char name fallback
    fallback_tok = _make_fake_id_token({
        "iss": "https://accounts.google.com",
        "aud": "cid",
        "exp": int(time.time()) + 60,
        "nonce": "n1",
        "sub": "s1",
        "email": "x@example.com",
        "email_verified": True,
    })
    identity = parse_and_validate_id_token(fallback_tok, expected_nonce="n1", expected_client_id="cid")
    assert identity.full_name == "Pengguna Google"

    # PKCE helper sanity
    verifier, challenge = build_pkce_pair()
    assert len(verifier) >= 43
    assert "=" not in challenge

    # Non-ASCII nonce must fail safely with invalid_state (no TypeError)
    non_ascii_nonce = _make_fake_id_token({
        "iss": "https://accounts.google.com",
        "aud": "cid",
        "exp": int(time.time()) + 60,
        "nonce": "nónce-ü",
        "sub": "s1",
        "email": "a@b.com",
        "email_verified": True,
    })
    with pytest.raises(GoogleOAuthError) as exc_non_ascii_nonce:
        parse_and_validate_id_token(non_ascii_nonce, expected_nonce="n1", expected_client_id="cid")
    assert exc_non_ascii_nonce.value.code == "invalid_state"

    # NaN exp must be rejected as oauth_failed
    nan_exp = _make_fake_id_token({
        "iss": "https://accounts.google.com",
        "aud": "cid",
        "exp": float("nan"),
        "nonce": "n1",
        "sub": "s1",
        "email": "a@b.com",
        "email_verified": True,
    })
    with pytest.raises(GoogleOAuthError) as exc_nan:
        parse_and_validate_id_token(nan_exp, expected_nonce="n1", expected_client_id="cid")
    assert exc_nan.value.code == "oauth_failed"


def test_google_callback_rejects_non_ascii_state_safely(monkeypatch):
    _enable_google_settings(monkeypatch)
    _, _, tx_cookie, _ = _start_oauth_flow()
    client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)
    resp = client.get(
        "/api/v1/auth/google/callback?code=abc&state=%C3%BC",
        follow_redirects=False,
    )
    assert resp.status_code == 302
    assert resp.headers["location"] == "http://localhost:3000/login?oauth_error=invalid_state"
    set_cookie = resp.headers.get("set-cookie", "")
    assert f"{OAUTH_TX_COOKIE_NAME}=" in set_cookie
    assert "Max-Age=0" in set_cookie or "expires=" in set_cookie.lower()


def test_authenticate_google_user_integrity_error_race_recovery(db_session):
    existing = User(
        email="race@example.com",
        password_hash=None,
        full_name="Race User",
        google_sub="sub-race-1",
    )
    db_session.add(existing)
    db_session.commit()

    auth = AuthService(db_session)
    with patch.object(db_session, "commit", side_effect=[IntegrityError("stmt", "params", "orig"), None]):
        # Simulate race where initial lookup missed but commit collided on email/sub
        with patch.object(auth, "_find_user_by_google_sub", side_effect=[None, existing]):
            resolved = auth.authenticate_google_user(
                google_sub="sub-race-1",
                email="race@example.com",
                full_name="Race User",
                email_verified=True,
            )
            assert resolved.id == existing.id
