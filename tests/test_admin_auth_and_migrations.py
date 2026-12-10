"""Tests for Fase 1: Admin RBAC, anti-pre-hijack bootstrap, CLI seed, and new DB models."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import base64
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlparse
import uuid

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from jose import jwt
import pytest
from sqlalchemy.exc import IntegrityError

from rezekify.api.deps import get_db, require_admin
from rezekify.api.main import app
from rezekify.core.config import Settings, settings
from rezekify.core.security import create_access_token, create_refresh_token, hash_otp_code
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
)
from rezekify.scripts import set_admin as set_admin_cli
from rezekify.services.auth import AuthService, set_user_admin_status
from rezekify.services.google_oauth import OAUTH_TX_COOKIE_NAME, GoogleOAuthError
from tests.test_api_endpoints import override_get_db


@pytest.fixture
def isolated_client(db_session):
    """TestClient wired to the isolated per-test SQLite session."""

    def _get_db():
        yield db_session

    app.dependency_overrides[get_db] = _get_db
    client = TestClient(app, raise_server_exceptions=False)
    yield client
    app.dependency_overrides[get_db] = override_get_db


def test_user_and_settings_new_column_defaults(db_session):
    """User.is_admin defaults False, custom_daily_ai_limit & shared_model_id nullable."""
    user = User(
        email="defaults@rezekify.id",
        password_hash="hashed",
        full_name="Default User",
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)

    assert user.is_admin is False
    assert user.custom_daily_ai_limit is None

    user_settings = UserSettings(user_id=user.id)
    db_session.add(user_settings)
    db_session.commit()
    db_session.refresh(user_settings)

    assert user_settings.shared_model_id is None
    assert AIProtocol.OPENAI.value == "OPENAI"
    assert AIProtocol.ANTHROPIC.value == "ANTHROPIC"
    assert {p.value for p in SharedAIProtocol} == {"OPENAI", "ANTHROPIC", "GEMINI"}


def test_shared_ai_quota_and_audit_models_persistence(db_session):
    """New Fase 1 models persist cleanly with UTC timestamps and unique daily usage constraint."""
    admin = User(email="model_admin@rezekify.id", password_hash="h", full_name="Admin", is_admin=True)
    db_session.add(admin)
    db_session.commit()

    cfg = PlatformAIConfig(id=1)
    provider = SharedAIProvider(
        name="Gemini Utama",
        protocol=SharedAIProtocol.GEMINI,
        base_url=None,
        priority=1,
        is_enabled=True,
    )
    db_session.add_all([cfg, provider])
    db_session.flush()

    key = SharedAIKey(
        provider_id=provider.id,
        label="Key A",
        encrypted_key="fernet-blob",
        key_hint="...abcd",
        cooldown_until=datetime(2026, 12, 10, 8, 0, tzinfo=timezone.utc),
    )
    model = SharedAIModel(
        provider_id=provider.id,
        model_name="gemini-2.5-flash",
        display_name="Gemini 2.5 Flash",
        supports_text=True,
        supports_vision=True,
        supports_audio=True,
        priority=1,
    )
    usage = UserDailyAIUsage(
        user_id=admin.id,
        usage_date=date(2026, 12, 10),
        request_count=2,
        bonus_quota=5,
    )
    platform_usage = PlatformDailyAIUsage(
        usage_date=date(2026, 12, 10),
        request_count=2,
    )
    audit = AdminAuditLog(
        admin_user_id=admin.id,
        action="CREATE_PROVIDER",
        target_type="shared_ai_provider",
        target_id=str(provider.id),
        details_json='{"name": "Gemini Utama"}',
    )
    db_session.add_all([key, model, usage, platform_usage, audit])
    db_session.commit()

    assert cfg.user_daily_shared_quota == 30
    assert cfg.global_daily_shared_cap == 2000
    assert cfg.guardrail_mode == "STRICT_FINANCE"
    assert key.failure_count == 0
    assert model.is_user_selectable is True
    assert platform_usage.request_count == 2
    assert audit.created_at is not None

    # Duplicate (user_id, usage_date) violates uq_user_daily_ai_usage
    dup = UserDailyAIUsage(user_id=admin.id, usage_date=date(2026, 12, 10), request_count=1)
    db_session.add(dup)
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_admin_emails_config_parses_csv_and_json_normalized():
    """ADMIN_EMAILS accepts comma-separated or JSON lists and normalizes whitespace/case."""
    s_csv = Settings(
        _env_file=None,
        ADMIN_EMAILS=" Admin@Rezekify.id , SECOND@rezekify.id , ",
    )
    assert s_csv.ADMIN_EMAILS == ["admin@rezekify.id", "second@rezekify.id"]

    s_json = Settings(
        _env_file=None,
        ADMIN_EMAILS='[" Boss@Rezekify.id ", "Ops@Rezekify.id"]',
    )
    assert s_json.ADMIN_EMAILS == ["boss@rezekify.id", "ops@rezekify.id"]


def test_require_admin_enforces_live_db_state(db_session):
    """require_admin rejects non-admins (403), allows admins (200), and revokes immediately on DB flip."""
    probe_app = FastAPI()

    def _get_db():
        yield db_session

    probe_app.dependency_overrides[get_db] = _get_db

    @probe_app.get("/admin-check")
    def _admin_check(admin: User = Depends(require_admin)):
        return {"ok": True, "email": admin.email}

    probe_client = TestClient(probe_app, raise_server_exceptions=False)

    regular = User(email="user@rezekify.id", password_hash="h", full_name="User", is_admin=False)
    admin = User(email="admin@rezekify.id", password_hash="h", full_name="Admin", is_admin=True)
    db_session.add_all([regular, admin])
    db_session.commit()
    db_session.refresh(regular)
    db_session.refresh(admin)

    user_token = create_access_token({"sub": str(regular.id), "email": regular.email})
    admin_token = create_access_token({"sub": str(admin.id), "email": admin.email})

    res_user = probe_client.get("/admin-check", headers={"Authorization": f"Bearer {user_token}"})
    assert res_user.status_code == 403
    assert res_user.json()["detail"] == "Akses ditolak. Halaman ini hanya tersedia untuk administrator."

    res_admin = probe_client.get("/admin-check", headers={"Authorization": f"Bearer {admin_token}"})
    assert res_admin.status_code == 200
    assert res_admin.json()["email"] == "admin@rezekify.id"

    # Flip is_admin to False in DB: existing valid token must immediately receive 403
    admin.is_admin = False
    db_session.commit()

    res_revoked = probe_client.get("/admin-check", headers={"Authorization": f"Bearer {admin_token}"})
    assert res_revoked.status_code == 403


def test_register_never_promotes_admin_emails_anti_pre_hijack(isolated_client, db_session, monkeypatch):
    """Self-registration with an email in ADMIN_EMAILS must NOT grant admin privileges."""
    monkeypatch.setattr(settings, "ADMIN_EMAILS", ["boss@rezekify.id"])

    resp = isolated_client.post(
        "/api/v1/auth/register",
        json={
            "email": "Boss@Rezekify.id",
            "password": "Password123!",
            "full_name": "Attacker Attempt",
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["user"]["is_admin"] is False

    created = db_session.query(User).filter_by(email="boss@rezekify.id").one()
    assert created.is_admin is False

    me_resp = isolated_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {body['access_token']}"},
    )
    assert me_resp.status_code == 200
    assert me_resp.json()["is_admin"] is False


def test_google_oauth_promotes_admin_email_case_insensitively(db_session, monkeypatch):
    """Verified Google OAuth login matching ADMIN_EMAILS promotes is_admin=True (case-insensitive)."""
    monkeypatch.setattr(settings, "ADMIN_EMAILS", ["Boss@Rezekify.id"])
    auth_svc = AuthService(db_session)

    with pytest.raises(GoogleOAuthError):
        auth_svc.authenticate_google_user(
            google_sub="sub-unverified",
            email="boss@rezekify.id",
            full_name="Unverified",
            email_verified=False,
        )

    user = auth_svc.authenticate_google_user(
        google_sub="sub-admin-1",
        email="  BOSS@rezekify.id ",
        full_name="Pemilik Rezekify",
        email_verified=True,
    )
    assert user.is_admin is True
    assert user.email == "boss@rezekify.id"

    # Subsequent non-admin Google login stays non-admin
    normal = auth_svc.authenticate_google_user(
        google_sub="sub-normal-1",
        email="normal@rezekify.id",
        full_name="Pengguna Biasa",
        email_verified=True,
    )
    assert normal.is_admin is False


def test_google_oauth_pre_hijacked_password_account_cannot_keep_password_when_promoted(
    isolated_client, db_session, monkeypatch
):
    """If an attacker pre-registered an ADMIN_EMAILS password account, Google verification invalidates that password."""
    monkeypatch.setattr(settings, "ADMIN_EMAILS", ["founder@rezekify.id"])
    reg = isolated_client.post(
        "/api/v1/auth/register",
        json={
            "email": "founder@rezekify.id",
            "password": "AttackerPassword123!",
            "full_name": "Pre Hijacker",
        },
    )
    assert reg.status_code == 200
    assert reg.json()["user"]["is_admin"] is False

    auth_svc = AuthService(db_session)
    promoted = auth_svc.authenticate_google_user(
        google_sub="sub-founder-real",
        email="FOUNDER@rezekify.id",
        full_name="Real Founder",
        email_verified=True,
    )
    assert promoted.is_admin is True

    # Attacker's pre-hijacked password must no longer work
    login_resp = isolated_client.post(
        "/api/v1/auth/login",
        json={"email": "founder@rezekify.id", "password": "AttackerPassword123!"},
    )
    assert login_resp.status_code == 401


def test_set_user_admin_status_and_cli_script(db_session, monkeypatch):
    """set_user_admin_status & CLI promotes/revokes cleanly and fails for missing email."""
    target = User(email="ops@rezekify.id", password_hash="h", full_name="Ops")
    db_session.add(target)
    db_session.commit()

    promoted = set_user_admin_status(db_session, " OPS@Rezekify.id ", True)
    assert promoted.is_admin is True

    revoked = set_user_admin_status(db_session, "ops@rezekify.id", False)
    assert revoked.is_admin is False

    with pytest.raises(ValueError):
        set_user_admin_status(db_session, "missing@rezekify.id", True)

    # CLI entrypoint test against same db_session
    monkeypatch.setattr(set_admin_cli, "SessionLocal", lambda: db_session)
    monkeypatch.setattr(db_session, "close", lambda: None)

    assert set_admin_cli.main(["--email", "ops@rezekify.id"]) == 0
    db_session.refresh(target)
    assert target.is_admin is True

    assert set_admin_cli.main(["--email", "ops@rezekify.id", "--revoke"]) == 0
    db_session.refresh(target)
    assert target.is_admin is False

    assert set_admin_cli.main(["--email", "nobody@rezekify.id"]) != 0


def test_auth_me_and_settings_expose_is_admin(isolated_client, db_session):
    """GET /api/v1/auth/me and GET /api/v1/settings include is_admin boolean."""
    user = User(
        email="checkme@rezekify.id",
        password_hash="h",
        full_name="Check Admin Flag",
        is_admin=True,
        monthly_cycle_day=1,
        safe_runway_threshold=Decimal("30000.00"),
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)

    token = create_access_token({"sub": str(user.id), "email": user.email})
    headers = {"Authorization": f"Bearer {token}"}

    me_resp = isolated_client.get("/api/v1/auth/me", headers=headers)
    assert me_resp.status_code == 200
    assert me_resp.json()["is_admin"] is True

    settings_resp = isolated_client.get("/api/v1/settings", headers=headers)
    assert settings_resp.status_code == 200
    assert settings_resp.json()["profile"]["is_admin"] is True


def _make_fake_google_id_token(claims: dict) -> str:
    header = base64.urlsafe_b64encode(json.dumps({"alg": "RS256", "typ": "JWT"}).encode()).rstrip(b"=").decode()
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=").decode()
    return f"{header}.{payload}.fake-signature"


def test_pre_hijack_tokens_invalidated_when_google_oauth_promotes_admin(
    isolated_client, db_session, monkeypatch
):
    """Pre-hijacker's access & refresh tokens immediately fail with 401 once Google OAuth promotes ADMIN_EMAILS."""
    monkeypatch.setattr(settings, "ADMIN_EMAILS", ["founder2@rezekify.id"])
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "test-google-client-id.apps.googleusercontent.com")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "test-google-client-secret")
    monkeypatch.setattr(settings, "GOOGLE_REDIRECT_URI", "http://localhost:3000/api/v1/auth/google/callback")
    monkeypatch.setattr(settings, "FRONTEND_URL", "http://localhost:3000")

    reg = isolated_client.post(
        "/api/v1/auth/register",
        json={
            "email": "founder2@rezekify.id",
            "password": "AttackerPassword123!",
            "full_name": "Pre Hijacker",
        },
    )
    assert reg.status_code == 200
    attacker_access_token = reg.json()["access_token"]
    attacker_refresh_cookie = reg.cookies.get("refresh_token")
    assert attacker_refresh_cookie

    assert isolated_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {attacker_access_token}"},
    ).status_code == 200
    assert isolated_client.get(
        "/api/v1/admin/overview",
        headers={"Authorization": f"Bearer {attacker_access_token}"},
    ).status_code == 403

    # Real founder signs in via Google OAuth
    isolated_client.cookies.clear()
    start_resp = isolated_client.get("/api/v1/auth/google/start", follow_redirects=False)
    assert start_resp.status_code == 302
    params = parse_qs(urlparse(start_resp.headers["location"]).query)
    tx_cookie = start_resp.cookies.get(OAUTH_TX_COOKIE_NAME)
    assert tx_cookie
    tx_claims = jwt.decode(tx_cookie, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])

    claims = {
        "iss": "accounts.google.com",
        "aud": settings.GOOGLE_CLIENT_ID,
        "exp": int(time.time()) + 300,
        "nonce": tx_claims["nonce"],
        "sub": "sub-founder2-real",
        "email": "FOUNDER2@rezekify.id",
        "email_verified": True,
        "name": "Real Founder 2",
    }
    mock_resp = SimpleNamespace(
        status_code=200,
        json=lambda: {
            "access_token": "google-access-token",
            "id_token": _make_fake_google_id_token(claims),
            "token_type": "Bearer",
        },
    )
    mock_client = AsyncMock()
    mock_client.post = AsyncMock(return_value=mock_resp)
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)

    isolated_client.cookies.set(OAUTH_TX_COOKIE_NAME, tx_cookie)
    with patch("rezekify.services.google_oauth.httpx.AsyncClient", return_value=mock_client):
        cb_resp = isolated_client.get(
            f"/api/v1/auth/google/callback?code=valid-code&state={params['state'][0]}",
            follow_redirects=False,
        )
    assert cb_resp.status_code == 302
    admin_refresh_cookie = cb_resp.cookies.get("refresh_token")
    assert admin_refresh_cookie

    user_row = db_session.query(User).filter_by(email="founder2@rezekify.id").one()
    assert user_row.is_admin is True
    assert user_row.password_hash is None
    assert user_row.token_version == 1

    # Attacker's pre-hijacked access_token & refresh_token are BOTH invalidated immediately (401)
    me_hijack = isolated_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {attacker_access_token}"},
    )
    assert me_hijack.status_code == 401
    assert me_hijack.json()["detail"] == "Sesi Anda tidak valid atau telah berakhir. Silakan masuk kembali."

    admin_hijack = isolated_client.get(
        "/api/v1/admin/overview",
        headers={"Authorization": f"Bearer {attacker_access_token}"},
    )
    assert admin_hijack.status_code == 401

    isolated_client.cookies.clear()
    isolated_client.cookies.set("refresh_token", attacker_refresh_cookie)
    refresh_hijack = isolated_client.post("/api/v1/auth/refresh")
    assert refresh_hijack.status_code == 401
    assert refresh_hijack.json()["detail"] == "Sesi Anda tidak valid atau telah berakhir. Silakan masuk kembali."

    # Freshly logged-in Google OAuth session succeeds cleanly
    isolated_client.cookies.clear()
    isolated_client.cookies.set("refresh_token", admin_refresh_cookie)
    refresh_admin = isolated_client.post("/api/v1/auth/refresh")
    assert refresh_admin.status_code == 200
    admin_access_token = refresh_admin.json()["access_token"]

    me_admin = isolated_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {admin_access_token}"},
    )
    assert me_admin.status_code == 200
    assert me_admin.json()["is_admin"] is True

    overview_admin = isolated_client.get(
        "/api/v1/admin/overview",
        headers={"Authorization": f"Bearer {admin_access_token}"},
    )
    assert overview_admin.status_code == 200


def test_reset_password_and_admin_demotion_invalidate_existing_tokens(isolated_client, db_session):
    """Password reset and admin revocation increment token_version and reject old/malformed tokens with 401."""
    reg = isolated_client.post(
        "/api/v1/auth/register",
        json={
            "email": "rotate@rezekify.id",
            "password": "OldPassword123!",
            "full_name": "Rotate User",
        },
    )
    assert reg.status_code == 200
    old_access = reg.json()["access_token"]
    old_refresh = reg.cookies.get("refresh_token")

    user = db_session.query(User).filter_by(email="rotate@rezekify.id").one()
    assert user.token_version == 0
    user.password_reset_otp_hash = hash_otp_code("123456")
    user.password_reset_expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)
    db_session.commit()

    AuthService(db_session).reset_password_with_otp("rotate@rezekify.id", "123456", "NewPassword123!")
    db_session.refresh(user)
    assert user.token_version == 1

    assert isolated_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {old_access}"},
    ).status_code == 401
    isolated_client.cookies.clear()
    isolated_client.cookies.set("refresh_token", old_refresh)
    assert isolated_client.post("/api/v1/auth/refresh").status_code == 401

    # Promote user to admin, login cleanly, then demote via another admin
    user.is_admin = True
    super_admin = User(email="superadmin@rezekify.id", password_hash="h", full_name="Super", is_admin=True)
    db_session.add(super_admin)
    db_session.commit()
    db_session.refresh(super_admin)

    isolated_client.cookies.clear()
    login_resp = isolated_client.post(
        "/api/v1/auth/login",
        json={"email": "rotate@rezekify.id", "password": "NewPassword123!"},
    )
    assert login_resp.status_code == 200
    demoted_access = login_resp.json()["access_token"]
    demoted_refresh = login_resp.cookies.get("refresh_token")

    super_token = create_access_token({"sub": str(super_admin.id), "email": super_admin.email, "tv": 0})
    demote_resp = isolated_client.post(
        f"/api/v1/admin/users/{user.id}/quota",
        headers={"Authorization": f"Bearer {super_token}"},
        json={"is_admin": False},
    )
    assert demote_resp.status_code == 200
    db_session.refresh(user)
    assert user.is_admin is False
    assert user.token_version == 2

    assert isolated_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {demoted_access}"},
    ).status_code == 401
    isolated_client.cookies.clear()
    isolated_client.cookies.set("refresh_token", demoted_refresh)
    assert isolated_client.post("/api/v1/auth/refresh").status_code == 401

    # Malformed tv claim rejected with 401
    bad_tv_access = create_access_token({"sub": str(super_admin.id), "email": super_admin.email, "tv": "not-an-int"})
    assert isolated_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {bad_tv_access}"},
    ).status_code == 401
    bad_tv_refresh = create_refresh_token({"sub": str(super_admin.id), "email": super_admin.email, "tv": "bad"})
    isolated_client.cookies.clear()
    isolated_client.cookies.set("refresh_token", bad_tv_refresh)
    assert isolated_client.post("/api/v1/auth/refresh").status_code == 401
