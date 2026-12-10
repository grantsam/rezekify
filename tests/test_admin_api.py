"""Tests for Fase 4: Admin API Router (/api/v1/admin/*), schemas, SSRF/sanitization, and audit logs."""

from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
import uuid

from fastapi.testclient import TestClient
import pytest

from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.core.crypto import decrypt_key, encrypt_key
from rezekify.core.security import create_access_token
from rezekify.core.timezone import app_today
from rezekify.db.models import (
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
from tests.test_api_endpoints import override_get_db


@pytest.fixture
def admin_client(db_session):
    """Isolated TestClient wired to per-test SQLite session with admin & regular users."""

    def _get_db():
        yield db_session

    app.dependency_overrides[get_db] = _get_db
    client = TestClient(app, raise_server_exceptions=False)

    admin = User(
        email="admin@rezekify.id",
        password_hash="hashed",
        full_name="Admin Utama",
        is_admin=True,
    )
    member = User(
        email="member@rezekify.id",
        password_hash="hashed",
        full_name="Pengguna Biasa",
        is_admin=False,
    )
    db_session.add_all([admin, member])
    db_session.commit()
    db_session.refresh(admin)
    db_session.refresh(member)

    admin_token = create_access_token({"sub": str(admin.id), "email": admin.email})
    member_token = create_access_token({"sub": str(member.id), "email": member.email})

    yield {
        "client": client,
        "db": db_session,
        "admin": admin,
        "member": member,
        "admin_headers": {"Authorization": f"Bearer {admin_token}"},
        "member_headers": {"Authorization": f"Bearer {member_token}"},
    }
    app.dependency_overrides[get_db] = override_get_db


def test_admin_endpoints_require_auth_and_admin_rbac(admin_client):
    """Unauthenticated gets 401 and non-admin gets 403 across all /api/v1/admin/* endpoints."""
    client = admin_client["client"]
    member_headers = admin_client["member_headers"]
    dummy_id = str(uuid.uuid4())

    endpoints = [
        ("GET", "/api/v1/admin/overview", None),
        ("GET", "/api/v1/admin/providers", None),
        ("POST", "/api/v1/admin/providers", {"name": "P", "protocol": "GEMINI"}),
        ("PUT", f"/api/v1/admin/providers/{dummy_id}", {"name": "P2"}),
        ("DELETE", f"/api/v1/admin/providers/{dummy_id}", None),
        ("POST", f"/api/v1/admin/providers/{dummy_id}/keys", {"label": "K", "api_key": "sk-12345678"}),
        ("PUT", f"/api/v1/admin/keys/{dummy_id}", {"is_enabled": False}),
        ("DELETE", f"/api/v1/admin/keys/{dummy_id}", None),
        (
            "POST",
            f"/api/v1/admin/providers/{dummy_id}/models",
            {"model_name": "gpt-4o-mini", "display_name": "GPT-4o Mini"},
        ),
        ("PUT", f"/api/v1/admin/models/{dummy_id}", {"priority": 5}),
        ("DELETE", f"/api/v1/admin/models/{dummy_id}", None),
        ("POST", f"/api/v1/admin/providers/{dummy_id}/test", {}),
        ("GET", "/api/v1/admin/config", None),
        ("PUT", "/api/v1/admin/config", {"is_shared_ai_paused": True}),
        ("GET", "/api/v1/admin/users", None),
        ("POST", f"/api/v1/admin/users/{dummy_id}/quota", {"bonus_delta": 5}),
    ]

    for method, path, payload in endpoints:
        unauth_res = client.request(method, path, json=payload)
        assert unauth_res.status_code == 401, f"Expected 401 for {method} {path}, got {unauth_res.status_code}"

        non_admin_res = client.request(method, path, json=payload, headers=member_headers)
        assert non_admin_res.status_code == 403, f"Expected 403 for {method} {path}, got {non_admin_res.status_code}"


def test_admin_rbac_rechecks_db_on_demotion(admin_client):
    """If an admin is demoted in DB, existing JWT is immediately rejected with 403."""
    client = admin_client["client"]
    db = admin_client["db"]
    admin = admin_client["admin"]
    headers = admin_client["admin_headers"]

    ok_res = client.get("/api/v1/admin/config", headers=headers)
    assert ok_res.status_code == 200

    admin.is_admin = False
    db.commit()

    denied_res = client.get("/api/v1/admin/config", headers=headers)
    assert denied_res.status_code == 403


def test_providers_crud_and_ssrf_validation(admin_client):
    """Providers CRUD validates SSRF URLs for OPENAI/ANTHROPIC and allows empty base_url for GEMINI."""
    client = admin_client["client"]
    db = admin_client["db"]
    headers = admin_client["admin_headers"]

    # Unsafe URLs rejected for OPENAI & ANTHROPIC
    for bad_url in [
        "",
        "http://api.openai.com/v1",
        "https://localhost/v1",
        "https://127.0.0.1/v1",
        "https://10.0.0.5/v1",
        "https://169.254.169.254/latest",
    ]:
        bad_res = client.post(
            "/api/v1/admin/providers",
            headers=headers,
            json={"name": "Bad OpenAI", "protocol": "OPENAI", "base_url": bad_url},
        )
        assert bad_res.status_code in (400, 422), f"Should reject {bad_url}"

    missing_anth_res = client.post(
        "/api/v1/admin/providers",
        headers=headers,
        json={"name": "Bad Anthropic", "protocol": "ANTHROPIC"},
    )
    assert missing_anth_res.status_code in (400, 422)

    # GEMINI allows empty base_url
    gem_res = client.post(
        "/api/v1/admin/providers",
        headers=headers,
        json={"name": "Gemini Shared", "protocol": "GEMINI", "base_url": "", "priority": 1},
    )
    assert gem_res.status_code == 200, gem_res.text
    gem_data = gem_res.json()
    assert gem_data["protocol"] == "GEMINI"
    assert gem_data["base_url"] is None
    assert gem_data["priority"] == 1

    # OPENAI normalizes trailing slash
    oai_res = client.post(
        "/api/v1/admin/providers",
        headers=headers,
        json={
            "name": "OpenAI Shared",
            "protocol": "OPENAI",
            "base_url": "https://api.openai.com/v1/",
            "priority": 2,
        },
    )
    assert oai_res.status_code == 200, oai_res.text
    oai_data = oai_res.json()
    assert oai_data["base_url"] == "https://api.openai.com/v1"

    # Update provider & block switching GEMINI -> OPENAI without base_url
    bad_switch = client.put(
        f"/api/v1/admin/providers/{gem_data['id']}",
        headers=headers,
        json={"protocol": "OPENAI"},
    )
    assert bad_switch.status_code in (400, 422)

    upd_res = client.put(
        f"/api/v1/admin/providers/{oai_data['id']}",
        headers=headers,
        json={"name": "OpenAI Primary", "priority": 1, "is_enabled": False},
    )
    assert upd_res.status_code == 200
    assert upd_res.json()["name"] == "OpenAI Primary"
    assert upd_res.json()["is_enabled"] is False

    list_res = client.get("/api/v1/admin/providers", headers=headers)
    assert list_res.status_code == 200
    assert len(list_res.json()) == 2

    del_res = client.delete(f"/api/v1/admin/providers/{oai_data['id']}", headers=headers)
    assert del_res.status_code == 200
    assert del_res.json()["success"] is True

    audits = db.query(AdminAuditLog).all()
    assert {a.action for a in audits} >= {"CREATE_PROVIDER", "UPDATE_PROVIDER", "DELETE_PROVIDER"}


def test_keys_crud_encryption_and_cooldown_reset(admin_client):
    """Keys are encrypted at rest, never returned raw, reject short keys, and reset cooldown."""
    client = admin_client["client"]
    db = admin_client["db"]
    headers = admin_client["admin_headers"]

    prov_res = client.post(
        "/api/v1/admin/providers",
        headers=headers,
        json={"name": "Gemini Pool", "protocol": "GEMINI"},
    )
    prov_id = prov_res.json()["id"]

    # Reject empty / whitespace / short (<8) keys
    for bad_key in ["", "       ", "short", "1234567"]:
        res = client.post(
            f"/api/v1/admin/providers/{prov_id}/keys",
            headers=headers,
            json={"label": "Bad", "api_key": bad_key},
        )
        assert res.status_code in (400, 422), f"Should reject key={bad_key!r}"

    raw_secret = "AIzaSySecretTestKey9876"
    add_res = client.post(
        f"/api/v1/admin/providers/{prov_id}/keys",
        headers=headers,
        json={"label": "Key Cadangan", "api_key": raw_secret},
    )
    assert add_res.status_code == 200, add_res.text
    key_data = add_res.json()
    assert key_data["key_hint"] == "...9876"
    assert raw_secret not in json.dumps(key_data)
    assert "encrypted_key" not in key_data

    db_key = db.query(SharedAIKey).filter(SharedAIKey.id == uuid.UUID(key_data["id"])).one()
    assert db_key.encrypted_key != raw_secret
    assert decrypt_key(db_key.encrypted_key) == raw_secret

    # Simulate cooldown + failure state (naive datetime to mirror SQLite behavior)
    db_key.cooldown_until = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(minutes=5)
    db_key.failure_count = 3
    db_key.last_error = "HTTP 429: Rate limit"
    db.commit()

    # Toggle disabled + reset cooldown
    upd_res = client.put(
        f"/api/v1/admin/keys/{key_data['id']}",
        headers=headers,
        json={"is_enabled": False, "reset_cooldown": True},
    )
    assert upd_res.status_code == 200, upd_res.text
    upd_data = upd_res.json()
    assert upd_data["is_enabled"] is False
    assert upd_data["cooldown_until"] is None
    assert upd_data["failure_count"] == 0
    assert upd_data["last_error"] is None
    assert upd_data["is_in_cooldown"] is False

    del_res = client.delete(f"/api/v1/admin/keys/{key_data['id']}", headers=headers)
    assert del_res.status_code == 200
    assert db.query(SharedAIKey).filter(SharedAIKey.id == uuid.UUID(key_data["id"])).first() is None


def test_models_crud_and_user_fallback_to_auto_on_delete(admin_client):
    """Models CRUD supports capabilities & priority, and deleting clears user shared_model_id to Auto."""
    client = admin_client["client"]
    db = admin_client["db"]
    headers = admin_client["admin_headers"]
    member = admin_client["member"]

    prov_res = client.post(
        "/api/v1/admin/providers",
        headers=headers,
        json={"name": "OpenRouter", "protocol": "OPENAI", "base_url": "https://openrouter.ai/api/v1"},
    )
    prov_id = prov_res.json()["id"]

    model_res = client.post(
        f"/api/v1/admin/providers/{prov_id}/models",
        headers=headers,
        json={
            "model_name": "openai/gpt-4o-mini",
            "display_name": "GPT-4o Mini",
            "supports_text": True,
            "supports_vision": True,
            "supports_audio": False,
            "priority": 10,
            "is_enabled": True,
            "is_user_selectable": True,
        },
    )
    assert model_res.status_code == 200, model_res.text
    model_data = model_res.json()
    assert model_data["supports_vision"] is True
    assert model_data["supports_audio"] is False
    assert model_data["priority"] == 10

    # Assign user settings to this shared model
    user_settings = UserSettings(
        user_id=member.id,
        ai_provider=AIProvider.SYSTEM,
        is_custom_ai_enabled=False,
        shared_model_id=uuid.UUID(model_data["id"]),
        ai_model="openai/gpt-4o-mini",
    )
    db.add(user_settings)
    db.commit()

    # Update model
    upd_res = client.put(
        f"/api/v1/admin/models/{model_data['id']}",
        headers=headers,
        json={"display_name": "GPT-4o Mini Turbo", "supports_audio": True, "priority": 5},
    )
    assert upd_res.status_code == 200
    assert upd_res.json()["display_name"] == "GPT-4o Mini Turbo"
    assert upd_res.json()["supports_audio"] is True
    assert upd_res.json()["priority"] == 5

    # Delete model -> user shared_model_id gracefully falls back to None (Auto)
    del_res = client.delete(f"/api/v1/admin/models/{model_data['id']}", headers=headers)
    assert del_res.status_code == 200

    db.refresh(user_settings)
    assert user_settings.shared_model_id is None
    assert user_settings.ai_model == "auto"


def test_provider_test_connection_openai_anthropic_gemini_and_sanitization(admin_client):
    """POST /providers/{id}/test probes OPENAI/ANTHROPIC/GEMINI cleanly and sanitizes failures/SSRF."""
    client = admin_client["client"]
    headers = admin_client["admin_headers"]

    # 1. OpenAI provider test
    oai_id = client.post(
        "/api/v1/admin/providers",
        headers=headers,
        json={"name": "OpenAI", "protocol": "OPENAI", "base_url": "https://api.openai.com/v1"},
    ).json()["id"]
    oai_key_id = client.post(
        f"/api/v1/admin/providers/{oai_id}/keys",
        headers=headers,
        json={"label": "Main", "api_key": "sk-openai-secret-123456"},
    ).json()["id"]
    client.post(
        f"/api/v1/admin/providers/{oai_id}/models",
        headers=headers,
        json={"model_name": "gpt-4o-mini", "display_name": "GPT-4o Mini"},
    )

    with (
        patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]),
        patch("rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.ping", return_value=None) as mock_ping,
    ):
        res_oai = client.post(
            f"/api/v1/admin/providers/{oai_id}/test",
            headers=headers,
            json={"key_id": oai_key_id},
        )
        assert res_oai.status_code == 200, res_oai.text
        assert res_oai.json()["valid"] is True
        mock_ping.assert_called_once()

    # 2. Anthropic provider test
    ant_id = client.post(
        "/api/v1/admin/providers",
        headers=headers,
        json={"name": "Anthropic", "protocol": "ANTHROPIC", "base_url": "https://api.anthropic.com"},
    ).json()["id"]
    client.post(
        f"/api/v1/admin/providers/{ant_id}/keys",
        headers=headers,
        json={"label": "Claude Key", "api_key": "sk-ant-secret-123456"},
    )
    client.post(
        f"/api/v1/admin/providers/{ant_id}/models",
        headers=headers,
        json={"model_name": "claude-3-5-haiku-latest", "display_name": "Claude Haiku"},
    )

    with (
        patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]),
        patch("rezekify.agent.providers.anthropic_compatible.AnthropicCompatibleAdapter.ping", return_value=None) as mock_ant_ping,
    ):
        res_ant = client.post(f"/api/v1/admin/providers/{ant_id}/test", headers=headers)
        assert res_ant.status_code == 200
        assert res_ant.json()["valid"] is True
        mock_ant_ping.assert_called_once()

    # 3. Gemini provider test
    gem_id = client.post(
        "/api/v1/admin/providers",
        headers=headers,
        json={"name": "Gemini", "protocol": "GEMINI"},
    ).json()["id"]
    client.post(
        f"/api/v1/admin/providers/{gem_id}/keys",
        headers=headers,
        json={"label": "Gem Key", "api_key": "AIzaSyGeminiSecretKey1234"},
    )

    fake_gem = MagicMock()
    fake_gem.models.generate_content.return_value = SimpleNamespace(text='{"action": "chat"}')
    with patch("google.genai.Client", return_value=fake_gem) as mock_genai:
        res_gem = client.post(f"/api/v1/admin/providers/{gem_id}/test", headers=headers)
        assert res_gem.status_code == 200
        assert res_gem.json()["valid"] is True
        mock_genai.assert_called_once_with(api_key="AIzaSyGeminiSecretKey1234")

    # 4. Sanitization of upstream secret-containing exception
    fake_gem.models.generate_content.side_effect = RuntimeError(
        "upstream failed at 10.0.0.88 with AIzaSyGeminiSecretKey1234 and trace"
    )
    with patch("google.genai.Client", return_value=fake_gem):
        res_err = client.post(f"/api/v1/admin/providers/{gem_id}/test", headers=headers)
        assert res_err.status_code == 200
        body = res_err.json()
        assert body["valid"] is False
        assert "AIzaSy" not in body["message"]
        assert "10.0.0.88" not in body["message"]
        assert "RuntimeError" not in body["message"]

    # 5. DNS-rebinding SSRF blocked at /test time
    with patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("127.0.0.1", 443))]):
        res_ssrf = client.post(f"/api/v1/admin/providers/{oai_id}/test", headers=headers)
        assert res_ssrf.status_code == 200
        assert res_ssrf.json()["valid"] is False
        assert "privat/loopback" in res_ssrf.json()["message"]


def test_platform_config_get_and_put_validation(admin_client):
    """GET/PUT /config persists PlatformAIConfig and enforces bounds + guardrail_mode."""
    client = admin_client["client"]
    db = admin_client["db"]
    headers = admin_client["admin_headers"]

    get_res = client.get("/api/v1/admin/config", headers=headers)
    assert get_res.status_code == 200
    cfg = get_res.json()
    assert cfg["user_daily_shared_quota"] == 30
    assert cfg["global_daily_shared_cap"] == 2000
    assert cfg["burst_chat_per_minute"] == 10
    assert cfg["burst_media_per_minute"] == 3
    assert cfg["burst_byok_per_minute"] == 20
    assert cfg["guardrail_mode"] == "STRICT_FINANCE"
    assert cfg["is_shared_ai_paused"] is False

    put_res = client.put(
        "/api/v1/admin/config",
        headers=headers,
        json={
            "is_shared_ai_paused": True,
            "user_daily_shared_quota": 45,
            "global_daily_shared_cap": 0,
            "burst_chat_per_minute": 15,
            "burst_media_per_minute": 5,
            "burst_byok_per_minute": 30,
            "guardrail_mode": "APP_ONLY",
        },
    )
    assert put_res.status_code == 200, put_res.text
    updated = put_res.json()
    assert updated["is_shared_ai_paused"] is True
    assert updated["user_daily_shared_quota"] == 45
    assert updated["global_daily_shared_cap"] == 0
    assert updated["guardrail_mode"] == "APP_ONLY"

    for bad_payload in [
        {"user_daily_shared_quota": 0},
        {"global_daily_shared_cap": -1},
        {"burst_chat_per_minute": 0},
        {"burst_media_per_minute": 0},
        {"burst_byok_per_minute": 0},
        {"guardrail_mode": "UNRESTRICTED"},
    ]:
        bad_res = client.put("/api/v1/admin/config", headers=headers, json=bad_payload)
        assert bad_res.status_code == 422

    assert db.query(AdminAuditLog).filter_by(action="UPDATE_PLATFORM_CONFIG").count() == 1


def test_admin_overview_wib_metrics_key_health_and_audit_logs(admin_client):
    """GET /overview returns WIB metrics, healthy/cooldown key counts, provider health, and audit logs."""
    client = admin_client["client"]
    db = admin_client["db"]
    admin = admin_client["admin"]
    headers = admin_client["admin_headers"]

    today_wib = app_today()
    db.add(PlatformAIConfig(id=1, global_daily_shared_cap=2000, is_shared_ai_paused=False))
    db.add(
        PlatformDailyAIUsage(
            usage_date=today_wib,
            request_count=128,
            guardrail_blocked_count=7,
            rate_limited_count=4,
        )
    )
    prov = SharedAIProvider(name="Gemini Utama", protocol=SharedAIProtocol.GEMINI, priority=1, is_enabled=True)
    db.add(prov)
    db.flush()
    db.add_all(
        [
            SharedAIKey(
                provider_id=prov.id,
                label="Healthy",
                encrypted_key=encrypt_key("AIzaSyHealthyKey1111"),
                key_hint="...1111",
                is_enabled=True,
                cooldown_until=None,
            ),
            SharedAIKey(
                provider_id=prov.id,
                label="Cooldown",
                encrypted_key=encrypt_key("AIzaSyCooldownKey2222"),
                key_hint="...2222",
                is_enabled=True,
                cooldown_until=datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(seconds=45),
            ),
            SharedAIKey(
                provider_id=prov.id,
                label="Disabled",
                encrypted_key=encrypt_key("AIzaSyDisabledKey3333"),
                key_hint="...3333",
                is_enabled=False,
            ),
            SharedAIModel(
                provider_id=prov.id,
                model_name="gemini-2.5-flash",
                display_name="Gemini 2.5 Flash",
                is_enabled=True,
            ),
            AdminAuditLog(
                admin_user_id=admin.id,
                action="CREATE_PROVIDER",
                target_type="shared_ai_provider",
                target_id=str(prov.id),
                details_json='{"name": "Gemini Utama"}',
            ),
        ]
    )
    db.commit()

    res = client.get("/api/v1/admin/overview", headers=headers)
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["usage_date"] == today_wib.isoformat()
    assert data["requests_today"] == 128
    assert data["global_daily_cap"] == 2000
    assert data["guardrail_blocked_today"] == 7
    assert data["rate_limited_today"] == 4
    assert data["healthy_keys_count"] == 1
    assert data["cooldown_keys_count"] == 1
    assert data["disabled_keys_count"] == 1
    assert len(data["providers"]) == 1
    assert data["providers"][0]["healthy_keys_count"] == 1
    assert data["providers"][0]["cooldown_keys_count"] == 1
    assert data["providers"][0]["max_cooldown_remaining_seconds"] > 0
    assert len(data["admin_audit_logs"]) >= 1
    assert data["admin_audit_logs"][0]["action"] == "CREATE_PROVIDER"


def test_users_search_escaping_quota_override_and_self_demote_guard(admin_client):
    """GET /users escapes %/_ wildcards and POST /users/{id}/quota handles bonus, reset, clear & self-demote."""
    client = admin_client["client"]
    db = admin_client["db"]
    admin = admin_client["admin"]
    member = admin_client["member"]
    headers = admin_client["admin_headers"]

    u_pct = User(email="promo100%user@rezekify.id", password_hash="h", full_name="Diskon 100%")
    u_other = User(email="promo100xuser@rezekify.id", password_hash="h", full_name="Diskon 100x")
    u_under = User(email="user_alpha@rezekify.id", password_hash="h", full_name="Alpha_Tester")
    u_nonunder = User(email="userxalpha@rezekify.id", password_hash="h", full_name="AlphaxTester")
    db.add_all([u_pct, u_other, u_under, u_nonunder])
    db.flush()
    db.add(UserDailyAIUsage(user_id=member.id, usage_date=app_today(), request_count=12, bonus_quota=3))
    db.commit()

    # Escaped % search
    res_pct = client.get("/api/v1/admin/users?search=100%25", headers=headers)
    assert res_pct.status_code == 200
    pct_emails = [u["email"] for u in res_pct.json()["items"]]
    assert pct_emails == ["promo100%user@rezekify.id"]

    # Escaped _ search
    res_under = client.get("/api/v1/admin/users?search=user_alpha", headers=headers)
    assert res_under.status_code == 200
    under_emails = [u["email"] for u in res_under.json()["items"]]
    assert under_emails == ["user_alpha@rezekify.id"]

    # Check member metrics
    res_mem = client.get("/api/v1/admin/users?search=member@rezekify.id", headers=headers)
    assert res_mem.status_code == 200
    mem_item = res_mem.json()["items"][0]
    assert mem_item["used_today"] == 12
    assert mem_item["bonus_today"] == 3
    assert mem_item["effective_limit"] == 33
    assert mem_item["remaining_today"] == 21
    assert mem_item["is_admin"] is False

    # Apply bonus_delta + custom_daily_ai_limit + promote
    res_q1 = client.post(
        f"/api/v1/admin/users/{member.id}/quota",
        headers=headers,
        json={"bonus_delta": 10, "custom_daily_ai_limit": 50, "is_admin": True},
    )
    assert res_q1.status_code == 200, res_q1.text
    q1 = res_q1.json()
    assert q1["bonus_today"] == 13
    assert q1["custom_daily_ai_limit"] == 50
    assert q1["effective_limit"] == 63
    assert q1["is_admin"] is True

    # Reset today usage without clearing custom_daily_ai_limit
    res_q2 = client.post(
        f"/api/v1/admin/users/{member.id}/quota",
        headers=headers,
        json={"reset_today_usage": True},
    )
    assert res_q2.status_code == 200
    q2 = res_q2.json()
    assert q2["used_today"] == 0
    assert q2["custom_daily_ai_limit"] == 50

    # Explicit clear of custom_daily_ai_limit with null + demote other user
    res_q3 = client.post(
        f"/api/v1/admin/users/{member.id}/quota",
        headers=headers,
        json={"custom_daily_ai_limit": None, "is_admin": False},
    )
    assert res_q3.status_code == 200
    q3 = res_q3.json()
    assert q3["custom_daily_ai_limit"] is None
    assert q3["effective_limit"] == 43  # default 30 + bonus 13
    assert q3["is_admin"] is False

    # Self-demotion blocked with 400
    self_demote = client.post(
        f"/api/v1/admin/users/{admin.id}/quota",
        headers=headers,
        json={"is_admin": False},
    )
    assert self_demote.status_code == 400
    db.refresh(admin)
    assert admin.is_admin is True

    assert db.query(AdminAuditLog).filter_by(action="UPDATE_USER_QUOTA").count() == 3
