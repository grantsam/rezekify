"""Tests for Settings API schemas, probe validator, and REST endpoints."""

from datetime import datetime, timezone
from decimal import Decimal
import json
from unittest.mock import patch
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from rezekify.api.deps import get_current_user, get_db
from rezekify.api.main import app
from rezekify.core.crypto import decrypt_key, encrypt_key
from rezekify.db.models import AIProtocol, AIProvider, Base, User, UserSettings
from rezekify.schemas.settings import (
    AIKeyValidateRequest,
    AISettingsResponse,
    AISettingsUpdateRequest,
    validate_ai_credentials,
)


def test_settings_schemas_serialization():
    ai_resp = AISettingsResponse(
        is_custom_ai_enabled=True,
        provider=AIProvider.CUSTOM,
        protocol=AIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        model="gpt-4o-mini",
        has_api_key=True,
        key_hint="...ab12",
    )
    assert ai_resp.provider == AIProvider.CUSTOM
    assert ai_resp.protocol == AIProtocol.OPENAI
    assert ai_resp.base_url == "https://api.openai.com/v1"


def test_validate_ai_credentials_success(monkeypatch):
    from rezekify.schemas import settings as settings_mod

    monkeypatch.setattr(
        "rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.ping",
        lambda self: None,
    )
    ok, msg = settings_mod.validate_ai_credentials(
        protocol=AIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        api_key="sk-valid-key",
        model="gpt-4o-mini",
    )
    assert ok is True


def test_validate_ai_credentials_auth_failure(monkeypatch):
    from rezekify.agent.providers.base import AuthError
    from rezekify.schemas import settings as settings_mod

    def _raise(self):
        raise AuthError("401")

    monkeypatch.setattr(
        "rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.ping", _raise
    )
    ok, msg = settings_mod.validate_ai_credentials(
        protocol=AIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        api_key="sk-bad-key",
        model="gpt-4o-mini",
    )
    assert ok is False
    assert "Kunci API ditolak" in msg
    assert "401" not in msg
    assert "Unauthorized" not in msg


def test_validate_ai_credentials_rate_limit_and_generic_error_sanitized(monkeypatch):
    from rezekify.agent.providers.base import RateLimitError
    from rezekify.schemas import settings as settings_mod

    def _raise_rate_limit(self):
        raise RateLimitError("429 Rate Limit")

    monkeypatch.setattr(
        "rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.ping",
        _raise_rate_limit,
    )
    ok, msg = settings_mod.validate_ai_credentials(
        protocol=AIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        api_key="sk-key",
        model="gpt-4o-mini",
    )
    assert ok is False
    assert "membatasi permintaan" in msg
    assert "429" not in msg
    assert "Rate Limit" not in msg

    def _raise_generic(self):
        raise RuntimeError("socket timeout at 192.168.1.99 internal")

    monkeypatch.setattr(
        "rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.ping",
        _raise_generic,
    )
    ok, msg = settings_mod.validate_ai_credentials(
        protocol=AIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        api_key="sk-key",
        model="gpt-4o-mini",
    )
    assert ok is False
    assert msg == "Tidak dapat terhubung ke layanan AI. Periksa URL layanan atau koneksi server lalu coba uji lagi."
    assert "socket timeout" not in msg


def test_validate_ai_credentials_rejects_http_scheme():
    ok, msg = validate_ai_credentials(
        protocol=AIProtocol.OPENAI,
        base_url="http://api.openai.com/v1",
        api_key="sk-valid-key",
        model="gpt-4o-mini",
    )
    assert ok is False
    assert "https" in msg.lower()


def test_validate_ai_credentials_rejects_private_ip():
    ok, msg = validate_ai_credentials(
        protocol=AIProtocol.OPENAI,
        base_url="https://10.0.0.1/v1",
        api_key="sk-valid-key",
        model="gpt-4o-mini",
    )
    assert ok is False


def test_update_request_requires_protocol_and_base_url_when_custom():
    import pytest
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        AISettingsUpdateRequest(
            is_custom_ai_enabled=True,
            provider=AIProvider.CUSTOM,
            model="gpt-4o-mini",
        )


def test_update_request_normalizes_trailing_slash_in_base_url():
    req = AISettingsUpdateRequest(
        is_custom_ai_enabled=True,
        provider=AIProvider.CUSTOM,
        protocol=AIProtocol.OPENAI,
        base_url="https://api.openai.com/v1/",
        model="gpt-4o-mini",
    )
    assert req.base_url == "https://api.openai.com/v1"



def test_validate_request_rejects_http_base_url():
    import pytest
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        AIKeyValidateRequest(
            protocol=AIProtocol.OPENAI,
            base_url="http://api.openai.com/v1",
            api_key="sk-valid-key",
            model="gpt-4o-mini",
        )


@pytest.fixture
def api_test_client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

    session = TestingSession()
    user = User(
        email="settings_user@rezekify.local",
        password_hash="test_pw_hash",
        full_name="Settings Tester",
        telegram_chat_id=888999,
        telegram_pairing_code="DK-TEST",
        pairing_code_expires_at=datetime.now(timezone.utc),
    )
    session.add(user)
    session.commit()
    session.refresh(user)

    def override_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    def override_user():
        db = TestingSession()
        try:
            return db.query(User).filter_by(id=user.id).one()
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = override_user
    client = TestClient(app, raise_server_exceptions=False)
    yield client, user, TestingSession
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(get_current_user, None)


def test_get_settings_auto_creates_default_and_omits_secrets(api_test_client):
    client, user, SessionMaker = api_test_client
    res = client.get("/api/v1/settings")
    assert res.status_code == 200
    data = res.json()

    assert "telegram" in data
    assert data["telegram"]["is_connected"] is True
    assert data["telegram"]["telegram_chat_id"] == 888999
    assert data["telegram"]["bot_username"] == "RezekifyBot"

    assert "ai" in data
    assert data["ai"]["is_custom_ai_enabled"] is False
    assert data["ai"]["provider"] == "SYSTEM"
    assert data["ai"]["protocol"] is None
    assert data["ai"]["base_url"] is None
    assert data["ai"]["model"] == "gemini-2.5-flash"
    assert data["ai"]["has_api_key"] is False
    assert data["ai"]["key_hint"] is None
    assert "encrypted_api_key" not in data["ai"]


def test_post_validate_ai_key_endpoint(api_test_client):
    client, _, _ = api_test_client
    with patch("rezekify.api.v1.settings_router.validate_ai_credentials") as mock_val:
        mock_val.return_value = (True, "OK")
        res = client.post(
            "/api/v1/settings/ai/validate",
            json={
                "protocol": "OPENAI",
                "base_url": "https://api.openai.com/v1",
                "api_key": "sk-Test12345678",
                "model": "gpt-4o-mini",
            },
        )
        assert res.status_code == 200
        assert res.json()["valid"] is True

        mock_val.return_value = (False, "bad key")
        res = client.post(
            "/api/v1/settings/ai/validate",
            json={
                "protocol": "OPENAI",
                "base_url": "https://api.openai.com/v1",
                "api_key": "bad-key-12345678",
            },
        )
        assert res.status_code == 400


def test_post_validate_ai_key_rejects_http(api_test_client):
    client, _, _ = api_test_client
    res = client.post(
        "/api/v1/settings/ai/validate",
        json={
            "protocol": "OPENAI",
            "base_url": "http://api.openai.com/v1",
            "api_key": "sk-Test12345678",
            "model": "gpt-4o-mini",
        },
    )
    assert res.status_code == 422  # Pydantic field validation rejects http scheme


def test_put_ai_settings_requires_key_when_enabling_byok(api_test_client):
    client, _, _ = api_test_client
    res = client.put(
        "/api/v1/settings/ai",
        json={
            "is_custom_ai_enabled": True,
            "provider": "CUSTOM",
            "protocol": "OPENAI",
            "base_url": "https://api.openai.com/v1",
            "model": "gpt-4o-mini",
        },
    )
    assert res.status_code == 400
    assert "Kunci API wajib diisi" in res.json()["detail"]


def test_put_ai_settings_updates_key_and_stores_endpoint(api_test_client):
    client, user, SessionMaker = api_test_client
    res = client.put(
        "/api/v1/settings/ai",
        json={
            "is_custom_ai_enabled": True,
            "provider": "CUSTOM",
            "protocol": "OPENAI",
            "base_url": "https://api.openai.com/v1",
            "model": "gpt-4o-mini",
            "api_key": "sk-brandNewKey123",
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["provider"] == "CUSTOM"
    assert data["protocol"] == "OPENAI"
    assert data["base_url"] == "https://api.openai.com/v1"
    assert data["has_api_key"] is True
    assert data["key_hint"] == "...y123"

    # Verify DB persistence
    db = SessionMaker()
    rec = db.query(UserSettings).filter_by(user_id=user.id).first()
    assert rec is not None
    assert rec.ai_provider == AIProvider.CUSTOM
    assert rec.ai_protocol == AIProtocol.OPENAI
    assert rec.ai_base_url == "https://api.openai.com/v1"
    assert decrypt_key(rec.encrypted_api_key) == "sk-brandNewKey123"
    db.close()


def test_put_ai_settings_missing_protocol_returns_422(api_test_client):
    client, _, _ = api_test_client
    res = client.put(
        "/api/v1/settings/ai",
        json={
            "is_custom_ai_enabled": True,
            "provider": "CUSTOM",
            "base_url": "https://api.openai.com/v1",
            "model": "gpt-4o-mini",
            "api_key": "sk-brandNewKey123",
        },
    )
    assert res.status_code == 422  # model validator: protocol required


def test_put_ai_settings_preserves_existing_key_when_omitted(api_test_client):
    client, user, SessionMaker = api_test_client
    # Pre-populate DB with existing encrypted key
    db = SessionMaker()
    rec = UserSettings(
        user_id=user.id,
        ai_provider=AIProvider.CUSTOM,
        ai_protocol=AIProtocol.OPENAI,
        ai_base_url="https://api.openai.com/v1",
        ai_model="gpt-4o-mini",
        encrypted_api_key=encrypt_key("existing-secret-key-1234"),
        key_hint="...1234",
        is_custom_ai_enabled=True,
    )
    db.merge(rec)
    db.commit()
    db.close()

    # Update only the model without providing api_key
    res = client.put(
        "/api/v1/settings/ai",
        json={
            "is_custom_ai_enabled": True,
            "provider": "CUSTOM",
            "protocol": "OPENAI",
            "base_url": "https://api.openai.com/v1",
            "model": "gpt-4o",
            "api_key": "",
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["model"] == "gpt-4o"
    assert data["protocol"] == "OPENAI"
    assert data["base_url"] == "https://api.openai.com/v1"
    assert data["has_api_key"] is True
    assert data["key_hint"] == "...1234"

    # Verify key wasn't deleted
    db = SessionMaker()
    db_rec = db.query(UserSettings).filter_by(user_id=user.id).first()
    assert decrypt_key(db_rec.encrypted_api_key) == "existing-secret-key-1234"
    db.close()


def test_unlink_telegram_endpoint(api_test_client):
    client, user, SessionMaker = api_test_client
    res = client.post("/api/v1/settings/telegram/unlink")
    assert res.status_code == 200
    assert res.json()["success"] is True

    # Verify user telegram fields cleared in DB
    db = SessionMaker()
    refreshed_user = db.query(User).filter_by(id=user.id).first()
    assert refreshed_user.telegram_chat_id is None
    assert refreshed_user.telegram_pairing_code is None
    assert refreshed_user.pairing_code_expires_at is None
    db.close()

    # Subsequent GET /settings reflects disconnected status
    get_res = client.get("/api/v1/settings")
    assert get_res.json()["telegram"]["is_connected"] is False


def test_get_settings_returns_profile(api_test_client):
    client, user, SessionMaker = api_test_client
    res = client.get("/api/v1/settings")
    assert res.status_code == 200
    data = res.json()
    assert "profile" in data
    profile = data["profile"]
    assert profile["email"] == "settings_user@rezekify.local"
    assert profile["monthly_cycle_day"] == 1
    assert Decimal(str(profile["safe_runway_threshold"])) == Decimal("30000.00")


def test_put_user_profile_success(api_test_client):
    client, user, SessionMaker = api_test_client
    res = client.put(
        "/api/v1/settings/profile",
        json={
            "monthly_cycle_day": 15,
            "safe_runway_threshold": 45000.00,
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["monthly_cycle_day"] == 15
    assert Decimal(str(data["safe_runway_threshold"])) == Decimal("45000.00")

    # Verify DB persistence
    db = SessionMaker()
    refreshed_user = db.query(User).filter_by(id=user.id).first()
    assert refreshed_user.monthly_cycle_day == 15
    assert Decimal(str(refreshed_user.safe_runway_threshold)) == Decimal("45000.00")
    db.close()

    # Subsequent GET /settings reflects updated profile
    get_res = client.get("/api/v1/settings")
    assert get_res.json()["profile"]["monthly_cycle_day"] == 15
    assert Decimal(str(get_res.json()["profile"]["safe_runway_threshold"])) == Decimal("45000.00")


def test_put_user_profile_validation_rejections(api_test_client):
    client, user, SessionMaker = api_test_client
    # monthly_cycle_day = 32 (invalid, > 31)
    res_bad_day = client.put(
        "/api/v1/settings/profile",
        json={"monthly_cycle_day": 32},
    )
    assert res_bad_day.status_code in (400, 422)

    # safe_runway_threshold = -1000 (invalid, <= 0)
    res_bad_threshold = client.put(
        "/api/v1/settings/profile",
        json={"safe_runway_threshold": -1000.00},
    )
    assert res_bad_threshold.status_code in (400, 422)

    # full_name too short after trim (invalid, < 2 chars)
    for bad_name in ("", "   ", "A", " A "):
        res_short_name = client.put(
            "/api/v1/settings/profile",
            json={"full_name": bad_name},
        )
        assert res_short_name.status_code == 422
        assert res_short_name.json()["detail"] == "Nama lengkap harus antara 2 dan 100 karakter."

    # full_name too long (> 100 chars)
    res_long_name = client.put(
        "/api/v1/settings/profile",
        json={"full_name": "A" * 101},
    )
    assert res_long_name.status_code == 422
    assert res_long_name.json()["detail"] == "Nama lengkap harus antara 2 dan 100 karakter."


def test_put_user_profile_updates_and_trims_full_name(api_test_client):
    client, user, SessionMaker = api_test_client
    res = client.put(
        "/api/v1/settings/profile",
        json={"full_name": "  Budi Santoso  "},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["full_name"] == "Budi Santoso"
    assert data["monthly_cycle_day"] == 1

    db = SessionMaker()
    refreshed_user = db.query(User).filter_by(id=user.id).first()
    assert refreshed_user.full_name == "Budi Santoso"
    db.close()

    get_res = client.get("/api/v1/settings")
    assert get_res.json()["profile"]["full_name"] == "Budi Santoso"


def test_put_multi_profile_byok_saves_sanitizes_and_preserves_existing_keys(api_test_client):
    client, user, SessionMaker = api_test_client

    save_payload = {
        "is_custom_ai_enabled": True,
        "provider": "CUSTOM",
        "model": "gpt-4o",
        "profiles": [
            {
                "id": "prof-openai",
                "name": "OpenAI Personal",
                "protocol": "OPENAI",
                "base_url": "https://api.openai.com/v1/",
                "models": [" gpt-4o-mini ", "gpt-4o", "gpt-4o-mini", ""],
                "active_key_id": "key-2",
                "keys": [
                    {"id": "key-1", "label": "Primary", "api_key": "sk-openai-primary-1111", "is_active": False},
                    {"id": "key-2", "label": "Backup", "api_key": "sk-openai-backup-2222", "is_active": True},
                ],
            },
            {
                "id": "prof-anthropic",
                "name": "Anthropic Work",
                "protocol": "ANTHROPIC",
                "base_url": "https://api.anthropic.com",
                "models": ["claude-3-5-sonnet-latest"],
                "active_key_id": "key-ant-1",
                "keys": [
                    {"id": "key-ant-1", "label": "Claude Key", "api_key": "sk-ant-work-3333", "is_active": True},
                ],
            },
        ],
        "active_profile_id": "prof-openai",
    }
    res = client.put("/api/v1/settings/ai", json=save_payload)
    assert res.status_code == 200
    raw_text = json.dumps(res.json())
    assert "sk-openai-primary-1111" not in raw_text
    assert "sk-openai-backup-2222" not in raw_text
    assert "sk-ant-work-3333" not in raw_text
    assert "encrypted_key" not in raw_text

    get_res = client.get("/api/v1/settings")
    assert get_res.status_code == 200
    ai_data = get_res.json()["ai"]
    get_raw = json.dumps(ai_data)
    assert "sk-openai-primary-1111" not in get_raw
    assert "sk-openai-backup-2222" not in get_raw
    assert "sk-ant-work-3333" not in get_raw
    assert "encrypted_key" not in get_raw

    assert ai_data["is_custom_ai_enabled"] is True
    assert ai_data["active_profile_id"] == "prof-openai"
    assert ai_data["model"] == "gpt-4o"
    assert ai_data["key_hint"] == "...2222"
    assert len(ai_data["profiles"]) == 2
    assert ai_data["profiles"][0]["base_url"] == "https://api.openai.com/v1"
    assert ai_data["profiles"][0]["models"] == ["gpt-4o-mini", "gpt-4o"]
    assert ai_data["profiles"][0]["keys"][1]["is_active"] is True
    assert ai_data["profiles"][0]["keys"][0]["is_active"] is False

    avail = ai_data["available_models"]
    assert avail[0]["source"] == "SYSTEM"
    assert avail[0]["profile_id"] is None
    assert avail[0]["shared_model_id"] is None
    assert avail[0]["profile_name"] == "Model Bawaan Platform"
    assert avail[0]["model"] == "auto"
    assert avail[0]["label"] == "Model Bawaan Platform: Auto (Rotasi Otomatis)"
    assert [(m["profile_id"], m["model"]) for m in avail[1:]] == [
        ("prof-openai", "gpt-4o-mini"),
        ("prof-openai", "gpt-4o"),
        ("prof-anthropic", "claude-3-5-sonnet-latest"),
    ]

    # Subsequent PUT omitting raw api_key preserves stored encrypted_key values
    update_payload = {
        "is_custom_ai_enabled": True,
        "active_profile_id": "prof-openai",
        "model": "gpt-4o-mini",
        "profiles": [
            {
                "id": "prof-openai",
                "name": "OpenAI Personal",
                "protocol": "OPENAI",
                "base_url": "https://api.openai.com/v1",
                "models": ["gpt-4o-mini", "gpt-4o"],
                "active_key_id": "key-1",
                "keys": [
                    {"id": "key-1", "label": "Primary", "is_active": True},
                    {"id": "key-2", "label": "Backup", "api_key": "", "is_active": False},
                ],
            },
            {
                "id": "prof-anthropic",
                "name": "Anthropic Work",
                "protocol": "ANTHROPIC",
                "base_url": "https://api.anthropic.com",
                "models": ["claude-3-5-sonnet-latest"],
                "active_key_id": "key-ant-1",
                "keys": [
                    {"id": "key-ant-1", "label": "Claude Key", "is_active": True},
                ],
            },
        ],
    }
    res2 = client.put("/api/v1/settings/ai", json=update_payload)
    assert res2.status_code == 200
    assert res2.json()["key_hint"] == "...1111"
    assert res2.json()["model"] == "gpt-4o-mini"

    db = SessionMaker()
    rec = db.query(UserSettings).filter_by(user_id=user.id).first()
    stored_profiles = json.loads(rec.byok_profiles_json)
    assert decrypt_key(stored_profiles[0]["keys"][0]["encrypted_key"]) == "sk-openai-primary-1111"
    assert decrypt_key(stored_profiles[0]["keys"][1]["encrypted_key"]) == "sk-openai-backup-2222"
    assert decrypt_key(stored_profiles[1]["keys"][0]["encrypted_key"]) == "sk-ant-work-3333"
    db.close()

    # Enabling a profile with 0 keys must return HTTP 400
    zero_key_res = client.put(
        "/api/v1/settings/ai",
        json={
            "is_custom_ai_enabled": True,
            "active_profile_id": "prof-empty",
            "profiles": [
                {
                    "id": "prof-empty",
                    "name": "Empty Profile",
                    "protocol": "OPENAI",
                    "base_url": "https://api.openai.com/v1",
                    "models": ["gpt-4o-mini"],
                    "keys": [],
                }
            ],
        },
    )
    assert zero_key_res.status_code == 400


def test_put_active_model_switches_between_profiles_and_system(api_test_client):
    client, _, _ = api_test_client
    client.put(
        "/api/v1/settings/ai",
        json={
            "is_custom_ai_enabled": True,
            "active_profile_id": "prof-openai",
            "model": "gpt-4o-mini",
            "profiles": [
                {
                    "id": "prof-openai",
                    "name": "OpenAI Personal",
                    "protocol": "OPENAI",
                    "base_url": "https://api.openai.com/v1",
                    "models": ["gpt-4o-mini"],
                    "active_key_id": "k1",
                    "keys": [{"id": "k1", "label": "K1", "api_key": "sk-openai-1111", "is_active": True}],
                },
                {
                    "id": "prof-anthropic",
                    "name": "Anthropic Work",
                    "protocol": "ANTHROPIC",
                    "base_url": "https://api.anthropic.com",
                    "models": ["claude-3-5-sonnet-latest"],
                    "active_key_id": "k2",
                    "keys": [{"id": "k2", "label": "K2", "api_key": "sk-ant-2222", "is_active": True}],
                },
                {
                    "id": "prof-nokey",
                    "name": "Draft Profile",
                    "protocol": "OPENAI",
                    "base_url": "https://api.openai.com/v1",
                    "models": ["gpt-4o"],
                    "keys": [],
                },
            ],
        },
    )

    sw_ant = client.put(
        "/api/v1/settings/ai/active-model",
        json={"provider": "CUSTOM", "profile_id": "prof-anthropic", "model": "claude-3-5-sonnet-latest"},
    )
    assert sw_ant.status_code == 200
    ant_data = sw_ant.json()
    assert ant_data["is_custom_ai_enabled"] is True
    assert ant_data["provider"] == "CUSTOM"
    assert ant_data["protocol"] == "ANTHROPIC"
    assert ant_data["active_profile_id"] == "prof-anthropic"
    assert ant_data["model"] == "claude-3-5-sonnet-latest"
    assert ant_data["key_hint"] == "...2222"

    sw_sys = client.put(
        "/api/v1/settings/ai/active-model",
        json={"provider": "SYSTEM", "profile_id": None, "model": "gemini-2.5-flash"},
    )
    assert sw_sys.status_code == 200
    sys_data = sw_sys.json()
    assert sys_data["is_custom_ai_enabled"] is False
    assert sys_data["provider"] == "SYSTEM"
    assert sys_data["active_profile_id"] is None
    assert sys_data["model"] == "gemini-2.5-flash"
    assert len(sys_data["profiles"]) == 3

    # Unknown profile, unknown model, and 0-key profile all fail with 400
    assert client.put(
        "/api/v1/settings/ai/active-model",
        json={"provider": "CUSTOM", "profile_id": "missing", "model": "gpt-4o"},
    ).status_code == 400
    assert client.put(
        "/api/v1/settings/ai/active-model",
        json={"provider": "CUSTOM", "profile_id": "prof-openai", "model": "non-existent"},
    ).status_code == 400
    assert client.put(
        "/api/v1/settings/ai/active-model",
        json={"provider": "CUSTOM", "profile_id": "prof-nokey", "model": "gpt-4o"},
    ).status_code == 400


def test_post_validate_ai_key_supports_saved_profile_key_id(api_test_client):
    client, _, _ = api_test_client
    save_res = client.put(
        "/api/v1/settings/ai",
        json={
            "is_custom_ai_enabled": True,
            "active_profile_id": "prof-1",
            "model": "gpt-4o-mini",
            "profiles": [
                {
                    "id": "prof-1",
                    "name": "OpenAI",
                    "protocol": "OPENAI",
                    "base_url": "https://api.openai.com/v1",
                    "models": ["gpt-4o-mini"],
                    "active_key_id": "key-saved-1",
                    "keys": [{"id": "key-saved-1", "label": "Saved", "api_key": "sk-saved-secret-9876", "is_active": True}],
                }
            ],
        },
    )
    assert save_res.status_code == 200

    with patch("rezekify.api.v1.settings_router.validate_ai_credentials") as mock_val:
        mock_val.return_value = (True, "OK")
        val_res = client.post(
            "/api/v1/settings/ai/validate",
            json={
                "protocol": "OPENAI",
                "base_url": "https://api.openai.com/v1",
                "profile_id": "prof-1",
                "key_id": "key-saved-1",
                "model": "gpt-4o-mini",
            },
        )
        assert val_res.status_code == 200
        assert val_res.json()["valid"] is True
        mock_val.assert_called_once_with(
            protocol=AIProtocol.OPENAI,
            base_url="https://api.openai.com/v1",
            api_key="sk-saved-secret-9876",
            model="gpt-4o-mini",
        )

    missing_ref = client.post(
        "/api/v1/settings/ai/validate",
        json={
            "protocol": "OPENAI",
            "base_url": "https://api.openai.com/v1",
            "profile_id": "prof-1",
            "key_id": "unknown-key",
            "model": "gpt-4o-mini",
        },
    )
    assert missing_ref.status_code in (400, 404)

    empty_ref = client.post(
        "/api/v1/settings/ai/validate",
        json={
            "protocol": "OPENAI",
            "base_url": "https://api.openai.com/v1",
            "model": "gpt-4o-mini",
        },
    )
    assert empty_ref.status_code == 422


def test_legacy_put_ai_settings_populates_profiles_and_preserves_on_system_switch(api_test_client):
    client, user, SessionMaker = api_test_client
    res = client.put(
        "/api/v1/settings/ai",
        json={
            "is_custom_ai_enabled": True,
            "provider": "CUSTOM",
            "protocol": "OPENAI",
            "base_url": "https://api.openai.com/v1",
            "model": "gpt-4o-mini",
            "api_key": "sk-legacy-key-5555",
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["active_profile_id"] is not None
    assert len(data["profiles"]) == 1
    assert data["profiles"][0]["models"] == ["gpt-4o-mini"]
    assert data["profiles"][0]["keys"][0]["key_hint"] == "...5555"

    # Switching back to SYSTEM via legacy PUT keeps saved profiles intact
    sys_res = client.put(
        "/api/v1/settings/ai",
        json={
            "is_custom_ai_enabled": False,
            "provider": "SYSTEM",
            "model": "gemini-2.5-flash",
        },
    )
    assert sys_res.status_code == 200
    sys_data = sys_res.json()
    assert sys_data["active_profile_id"] is None
    assert len(sys_data["profiles"]) == 1
    assert sys_data["available_models"][0]["source"] == "SYSTEM"
    assert len(sys_data["available_models"]) == 2

