import pytest
from pydantic import ValidationError
from rezekify.core.config import Settings


def test_allowed_hosts_environment_formats(monkeypatch):
    from fastapi import FastAPI
    from fastapi.middleware.trustedhost import TrustedHostMiddleware
    from fastapi.testclient import TestClient
    from fastapi.responses import PlainTextResponse

    monkeypatch.setenv("ALLOWED_HOSTS", '["localhost", "testserver"]')
    json_settings = Settings(_env_file=None)
    assert json_settings.ALLOWED_HOSTS == ["localhost", "testserver"]

    monkeypatch.setenv("ALLOWED_HOSTS", "localhost, testserver")
    comma_settings = Settings(_env_file=None)
    assert comma_settings.ALLOWED_HOSTS == ["localhost", "testserver"]

    app = FastAPI()
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=comma_settings.ALLOWED_HOSTS)
    app.add_api_route("/healthz", lambda: PlainTextResponse("ok"))
    client = TestClient(app)
    assert client.get("/healthz", headers={"host": "localhost"}).status_code == 200
    blocked = client.get("/healthz", headers={"host": "unlisted.example"})
    assert blocked.status_code == 400
    assert "Invalid host header" in blocked.text


def test_development_allows_default_secret_key():
    s = Settings(
        _env_file=None,
        ENVIRONMENT="development",
        SECRET_KEY="rezekify-secure-random-jwt-key-development",
    )
    assert s.SECRET_KEY == "rezekify-secure-random-jwt-key-development"


def test_production_rejects_default_secret_key():
    with pytest.raises(ValidationError) as exc:
        Settings(
            _env_file=None,
            ENVIRONMENT="production",
            SECRET_KEY="rezekify-secure-random-jwt-key-development",
        )
    assert "SECRET_KEY must be securely set in production" in str(exc.value)


def test_production_rejects_empty_secret_key():
    with pytest.raises(ValidationError) as exc:
        Settings(
            _env_file=None,
            ENVIRONMENT="production",
            SECRET_KEY="",
        )
    assert "SECRET_KEY must be securely set in production" in str(exc.value)


def test_production_rejects_whitespace_secret_key():
    with pytest.raises(ValidationError) as exc:
        Settings(
            _env_file=None,
            ENVIRONMENT="production",
            SECRET_KEY="   ",
        )
    assert "SECRET_KEY must be securely set in production" in str(exc.value)


def test_production_accepts_secure_secret_key():
    s = Settings(
        _env_file=None,
        ENVIRONMENT="production",
        SECRET_KEY="a-very-strong-production-secret-key-32-chars-long",
    )
    assert s.SECRET_KEY == "a-very-strong-production-secret-key-32-chars-long"


def test_trusted_host_middleware_blocks_unauthorized_host():
    from fastapi.testclient import TestClient
    from rezekify.api.main import app

    client = TestClient(app)
    # Valid host
    res_valid = client.get("/healthz", headers={"host": "localhost"})
    assert res_valid.status_code in [200, 503]

    # Spoofed/Untrusted host
    res_invalid = client.get("/healthz", headers={"host": "malicious-domain.com"})
    assert res_invalid.status_code == 400
    assert "Invalid host header" in res_invalid.text


def test_encryption_key_validation_accepts_valid_fernet_and_blank():
    from cryptography.fernet import Fernet

    valid_key = Fernet.generate_key().decode("utf-8")
    with_key = Settings(
        _env_file=None,
        ENVIRONMENT="production",
        SECRET_KEY="a-very-strong-production-secret-key-32-chars-long",
        ENCRYPTION_KEY=valid_key,
    )
    assert with_key.ENCRYPTION_KEY == valid_key

    blank_fallback = Settings(
        _env_file=None,
        ENVIRONMENT="production",
        SECRET_KEY="a-very-strong-production-secret-key-32-chars-long",
        ENCRYPTION_KEY="   ",
    )
    assert blank_fallback.ENCRYPTION_KEY == "   "


def test_malformed_encryption_key_raises_validation_error():
    for bad_key in ("not-a-valid-fernet-key", "dG9vLXNob3J0"):
        with pytest.raises(ValidationError) as exc:
            Settings(
                _env_file=None,
                ENVIRONMENT="development",
                ENCRYPTION_KEY=bad_key,
            )
        assert "ENCRYPTION_KEY must be a valid base64-encoded 32-byte Fernet key." in str(exc.value)


def test_allowed_origins_environment_formats(monkeypatch):
    monkeypatch.setenv("ALLOWED_ORIGINS", "http://localhost, https://app.example.com/")
    comma_settings = Settings(_env_file=None)
    assert comma_settings.ALLOWED_ORIGINS == ["http://localhost", "https://app.example.com"]

    monkeypatch.setenv("ALLOWED_ORIGINS", '["https://a.example.com/", "http://localhost"]')
    json_settings = Settings(_env_file=None)
    assert json_settings.ALLOWED_ORIGINS == ["https://a.example.com", "http://localhost"]


def test_gateway_secret_middleware_enforces_header_when_configured(monkeypatch):
    from fastapi.testclient import TestClient
    from rezekify.api.main import app
    from rezekify.core.config import settings

    client = TestClient(app)

    monkeypatch.setattr(settings, "GATEWAY_SECRET", "")
    res_open = client.post("/api/v1/auth/logout", headers={"host": "localhost"})
    assert res_open.status_code != 403

    monkeypatch.setattr(settings, "GATEWAY_SECRET", "super-secret-gateway-token")
    res_missing = client.post("/api/v1/auth/logout", headers={"host": "localhost"})
    assert res_missing.status_code == 403
    assert res_missing.json() == {"detail": "Forbidden"}

    res_wrong = client.post(
        "/api/v1/auth/logout",
        headers={"host": "localhost", "X-Gateway-Secret": "wrong-token"},
    )
    assert res_wrong.status_code == 403

    res_valid = client.post(
        "/api/v1/auth/logout",
        headers={"host": "localhost", "X-Gateway-Secret": "super-secret-gateway-token"},
    )
    assert res_valid.status_code != 403

    # Internal container healthcheck path remains reachable without X-Gateway-Secret
    res_health = client.get("/healthz", headers={"host": "localhost"})
    assert res_health.status_code in [200, 503]



