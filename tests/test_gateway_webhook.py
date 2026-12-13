"""Tests for healthz probe and Telegram webhook gateway router."""

import logging
from unittest.mock import MagicMock
import httpx
import pytest
from fastapi.testclient import TestClient

from rezekify.api.deps import get_db
from rezekify.api.main import app


@pytest.fixture
def client(db_session, monkeypatch):
    from rezekify.core.config import settings

    monkeypatch.setattr(settings, "TELEGRAM_WEBHOOK_SECRET", "")
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "")

    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    yield TestClient(app)
    app.dependency_overrides.pop(get_db, None)


def test_healthz_endpoint_healthy(client):
    response = client.get("/healthz")
    assert response.status_code == 200
    data = response.json()
    assert data == {
        "status": "healthy",
        "database": "connected",
        "version": "1.0.0",
    }


def test_healthz_endpoint_unhealthy(client):
    mock_session = MagicMock()
    mock_session.execute.side_effect = Exception("Database connection failure")

    def broken_get_db():
        yield mock_session

    app.dependency_overrides[get_db] = broken_get_db
    try:
        response = client.get("/healthz")
        assert response.status_code == 503
        data = response.json()
        assert data == {
            "status": "unhealthy",
            "database": "disconnected",
            "version": "1.0.0",
        }
    finally:
        app.dependency_overrides.pop(get_db, None)


def test_telegram_webhook_start_command(client):
    payload = {
        "update_id": 10001,
        "message": {
            "message_id": 1,
            "chat": {"id": 12345},
            "text": "/start",
        },
    }
    response = client.post("/api/v1/gateway/telegram/webhook", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert "Selamat datang di Bot Keuangan Rezekify" in data["result"]


def test_telegram_webhook_empty_payload(client):
    response = client.post("/api/v1/gateway/telegram/webhook", json={})
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert "Data pesan Telegram tidak lengkap" in data["result"]


def test_telegram_webhook_unlinked_user(client, db_session, monkeypatch):
    # AI text is acked immediately and processed in the background;
    # the unlinked reply arrives as a Telegram message, not in the
    # webhook response body.
    from sqlalchemy.orm import sessionmaker

    from rezekify.api.v1 import gateway_router
    from rezekify.core.config import settings
    from rezekify.gateway.telegram_bot import clear_dedup_cache

    clear_dedup_cache()
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "live-bot-token")
    sent = []
    monkeypatch.setattr(
        gateway_router,
        "send_telegram_message",
        lambda chat_id, text: sent.append((chat_id, text)) or True,
    )
    monkeypatch.setattr(
        gateway_router,
        "_session_factory",
        sessionmaker(bind=db_session.get_bind()),
    )
    payload = {
        "update_id": 10002,
        "message": {
            "message_id": 2,
            "chat": {"id": 888888},
            "text": "beli kopi 25rb",
        },
    }
    response = client.post("/api/v1/gateway/telegram/webhook", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["result"] == "accepted"
    assert "memproses" in sent[0][1].lower()
    assert "belum terhubung" in sent[1][1]


def test_telegram_webhook_secret_constant_time_comparison(client, monkeypatch):
    from rezekify.core.config import settings

    monkeypatch.setattr(settings, "TELEGRAM_WEBHOOK_SECRET", "super-secret-telegram-token")

    payload = {"update_id": 10003}

    # 1. Matching secret token -> 200 OK
    resp_valid = client.post(
        "/api/v1/gateway/telegram/webhook",
        json=payload,
        headers={"X-Telegram-Bot-Api-Secret-Token": "super-secret-telegram-token"},
    )
    assert resp_valid.status_code == 200
    assert resp_valid.json()["status"] == "ok"

    # 2. Invalid secret token -> 403 Forbidden
    resp_invalid = client.post(
        "/api/v1/gateway/telegram/webhook",
        json=payload,
        headers={"X-Telegram-Bot-Api-Secret-Token": "wrong-secret"},
    )
    assert resp_invalid.status_code == 403
    assert resp_invalid.json()["detail"] == "Invalid Telegram webhook secret token"

    # 3. Missing secret token -> 403 Forbidden
    resp_missing = client.post("/api/v1/gateway/telegram/webhook", json=payload)
    assert resp_missing.status_code == 403
    assert resp_missing.json()["detail"] == "Invalid Telegram webhook secret token"


def test_telegram_webhook_production_requires_secret(client, monkeypatch):
    from rezekify.core.config import settings

    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "TELEGRAM_WEBHOOK_SECRET", "")

    payload = {"update_id": 10004}
    response = client.post("/api/v1/gateway/telegram/webhook", json=payload)
    assert response.status_code == 500
    assert "Telegram webhook secret must be configured in production" in response.json()["detail"]


def test_telegram_webhook_duplicate_update_id_rejected(client):
    from rezekify.gateway.telegram_bot import clear_dedup_cache

    clear_dedup_cache()

    payload = {
        "update_id": 99999,
        "message": {
            "message_id": 1,
            "chat": {"id": 12345},
            "text": "/start",
        },
    }

    response1 = client.post("/api/v1/gateway/telegram/webhook", json=payload)
    assert response1.status_code == 200
    data1 = response1.json()
    assert data1["status"] == "ok"

    response2 = client.post("/api/v1/gateway/telegram/webhook", json=payload)
    assert response2.status_code == 200
    data2 = response2.json()
    assert data2["status"] == "ok"
    assert "sudah diproses" in data2["result"] or "duplikat" in data2["result"]


def _make_mock_httpx_client(calls, responder):
    class _FakeClient:
        def __init__(self, *args, **kwargs):
            self.default_timeout = kwargs.get("timeout")

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def post(self, url, **kwargs):
            timeout = kwargs.get("timeout", self.default_timeout)
            calls.append(("POST", url, kwargs.get("json"), kwargs.get("params"), timeout))
            return responder("POST", url, kwargs)

        def get(self, url, **kwargs):
            timeout = kwargs.get("timeout", self.default_timeout)
            calls.append(("GET", url, kwargs.get("json"), kwargs.get("params"), timeout))
            return responder("GET", url, kwargs)

    return _FakeClient


def test_send_telegram_message_missing_inputs(monkeypatch):
    from rezekify.core.config import settings
    from rezekify.gateway.telegram_bot import send_telegram_message

    calls = []
    monkeypatch.setattr(httpx, "Client", _make_mock_httpx_client(calls, lambda *a: None))
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "")

    assert send_telegram_message(123, "hello") is False
    assert send_telegram_message(123, "", bot_token="tok") is False
    assert send_telegram_message(0, "hello", bot_token="tok") is False
    assert calls == []


def test_send_telegram_message_success_and_truncation(monkeypatch):
    from rezekify.core.config import settings
    from rezekify.gateway.telegram_bot import send_telegram_message

    calls = []

    def responder(method, url, kwargs):
        return httpx.Response(200, json={"ok": True}, request=httpx.Request(method, url))

    monkeypatch.setattr(httpx, "Client", _make_mock_httpx_client(calls, responder))
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "settings-token-123")

    long_text = "x" * 5000
    assert send_telegram_message(999, long_text) is True
    assert len(calls) == 1
    method, url, payload, _, timeout = calls[0]
    assert method == "POST"
    assert url == "https://api.telegram.org/botsettings-token-123/sendMessage"
    assert timeout == 10.0
    assert payload == {"chat_id": 999, "text": "x" * 4096, "parse_mode": "HTML"}

    calls.clear()
    assert send_telegram_message(999, "plain", parse_mode=None) is True
    assert len(calls) == 1
    assert calls[0][2] == {"chat_id": 999, "text": "plain"}
    assert "parse_mode" not in calls[0][2]


def test_send_telegram_message_html_400_falls_back_to_plain_text(monkeypatch):
    from rezekify.gateway.telegram_bot import send_telegram_message

    calls = []

    def responder(method, url, kwargs):
        if kwargs.get("json", {}).get("parse_mode") == "HTML":
            return httpx.Response(400, request=httpx.Request(method, url))
        return httpx.Response(200, json={"ok": True}, request=httpx.Request(method, url))

    monkeypatch.setattr(httpx, "Client", _make_mock_httpx_client(calls, responder))

    assert (
        send_telegram_message(
            321,
            "<b>Halo</b> &amp; &lt;b&gt;User&lt;/b&gt;",
            bot_token="tok-fallback",
        )
        is True
    )
    assert len(calls) == 2
    assert calls[0][2]["parse_mode"] == "HTML"
    assert "parse_mode" not in calls[1][2]
    assert calls[1][2]["text"] == "Halo & <b>User</b>"

    # Non-400 HTTP error (e.g. 500) must NOT retry as plain text
    calls.clear()
    monkeypatch.setattr(
        httpx,
        "Client",
        _make_mock_httpx_client(
            calls,
            lambda method, url, kwargs: httpx.Response(500, request=httpx.Request(method, url)),
        ),
    )
    assert send_telegram_message(321, "<b>Halo</b>", bot_token="tok-500") is False
    assert len(calls) == 1


def test_send_telegram_message_http_error_never_logs_token(monkeypatch, caplog):
    from rezekify.gateway.telegram_bot import send_telegram_message

    secret_token = "999999:SUPER_SECRET_TOKEN_XYZ"
    calls = []

    def responder(method, url, kwargs):
        if kwargs.get("json", {}).get("chat_id") == 1:
            return httpx.Response(400, request=httpx.Request(method, url))
        raise httpx.ConnectError("network down", request=httpx.Request(method, url))

    monkeypatch.setattr(httpx, "Client", _make_mock_httpx_client(calls, responder))
    monkeypatch.setattr(logging.getLogger("rezekify.gateway.telegram_bot"), "disabled", False)

    with caplog.at_level(logging.WARNING, logger="rezekify.gateway.telegram_bot"):
        assert send_telegram_message(1, "hi", bot_token=secret_token) is False
        assert send_telegram_message(2, "hi", bot_token=secret_token) is False

    assert secret_token not in caplog.text
    assert "api.telegram.org/bot" not in caplog.text
    assert "400" in caplog.text
    assert "ConnectError" in caplog.text


def test_download_telegram_file_missing_inputs(monkeypatch):
    from rezekify.core.config import settings
    from rezekify.gateway.telegram_bot import download_telegram_file

    calls = []
    monkeypatch.setattr(httpx, "Client", _make_mock_httpx_client(calls, lambda *a: None))
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "")

    assert download_telegram_file("file-1") is None
    assert download_telegram_file("", bot_token="tok") is None
    assert calls == []


def test_download_telegram_file_success(monkeypatch):
    from rezekify.core.config import settings
    from rezekify.gateway.telegram_bot import download_telegram_file

    calls = []
    expected = b"\xff\xd8\xff\xe0receipt-jpeg"

    def responder(method, url, kwargs):
        if url.endswith("/getFile"):
            return httpx.Response(
                200,
                json={"ok": True, "result": {"file_path": "photos/r.jpg", "file_size": len(expected)}},
                request=httpx.Request(method, url),
            )
        return httpx.Response(200, content=expected, request=httpx.Request(method, url))

    monkeypatch.setattr(httpx, "Client", _make_mock_httpx_client(calls, responder))
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "bot-tok-abc")

    data = download_telegram_file("file-123")
    assert data == expected
    assert len(calls) == 2
    assert calls[0] == (
        "GET",
        "https://api.telegram.org/botbot-tok-abc/getFile",
        None,
        {"file_id": "file-123"},
        10.0,
    )
    assert calls[1] == (
        "GET",
        "https://api.telegram.org/file/botbot-tok-abc/photos/r.jpg",
        None,
        None,
        20.0,
    )


def test_download_telegram_file_oversize_metadata_and_content(monkeypatch):
    from rezekify.gateway.telegram_bot import download_telegram_file

    calls = []

    def responder_meta_oversize(method, url, kwargs):
        return httpx.Response(
            200,
            json={"ok": True, "result": {"file_path": "photos/big.jpg", "file_size": 200}},
            request=httpx.Request(method, url),
        )

    monkeypatch.setattr(httpx, "Client", _make_mock_httpx_client(calls, responder_meta_oversize))
    assert download_telegram_file("big-1", bot_token="tok", max_bytes=100) is None
    assert len(calls) == 1

    calls.clear()

    def responder_body_oversize(method, url, kwargs):
        if url.endswith("/getFile"):
            return httpx.Response(
                200,
                json={"ok": True, "result": {"file_path": "photos/big2.jpg"}},
                request=httpx.Request(method, url),
            )
        return httpx.Response(200, content=b"a" * 101, request=httpx.Request(method, url))

    monkeypatch.setattr(httpx, "Client", _make_mock_httpx_client(calls, responder_body_oversize))
    assert download_telegram_file("big-2", bot_token="tok", max_bytes=100) is None
    assert len(calls) == 2


def test_download_telegram_file_error_never_logs_token(monkeypatch, caplog):
    from rezekify.gateway.telegram_bot import download_telegram_file

    secret_token = "888888:SECRET_DOWNLOAD_TOKEN"
    calls = []

    def responder(method, url, kwargs):
        raise httpx.ConnectError("timeout", request=httpx.Request(method, url))

    monkeypatch.setattr(httpx, "Client", _make_mock_httpx_client(calls, responder))
    monkeypatch.setattr(logging.getLogger("rezekify.gateway.telegram_bot"), "disabled", False)

    with caplog.at_level(logging.WARNING, logger="rezekify.gateway.telegram_bot"):
        assert download_telegram_file("f1", bot_token=secret_token) is None

    assert secret_token not in caplog.text
    assert "api.telegram.org" not in caplog.text
    assert "ConnectError" in caplog.text


def test_telegram_webhook_sends_reply_and_wires_downloaders(client, monkeypatch):
    from rezekify.api.v1 import gateway_router
    from rezekify.core.config import settings
    from rezekify.gateway.telegram_bot import clear_dedup_cache, download_telegram_file

    clear_dedup_cache()
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "live-bot-token")

    sent = []
    monkeypatch.setattr(
        gateway_router,
        "send_telegram_message",
        lambda chat_id, text: sent.append((chat_id, text)) or True,
    )

    init_kwargs = {}
    orig_gateway = gateway_router.TelegramGateway

    def spy_gateway(**kwargs):
        init_kwargs.update(kwargs)
        return orig_gateway(**kwargs)

    monkeypatch.setattr(gateway_router, "TelegramGateway", spy_gateway)

    payload = {
        "update_id": 20001,
        "edited_message": {
            "message_id": 10,
            "chat": {"id": 555666},
            "text": "/start",
        },
    }
    resp = client.post("/api/v1/gateway/telegram/webhook", json=payload)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert init_kwargs["photo_downloader"] is download_telegram_file
    assert init_kwargs["voice_downloader"] is download_telegram_file
    assert sent == [(555666, body["result"])]


def test_telegram_webhook_skips_reply_on_duplicate_or_missing_token(client, monkeypatch):
    from rezekify.api.v1 import gateway_router
    from rezekify.core.config import settings
    from rezekify.gateway.telegram_bot import clear_dedup_cache

    clear_dedup_cache()
    sent = []
    monkeypatch.setattr(
        gateway_router,
        "send_telegram_message",
        lambda chat_id, text: sent.append((chat_id, text)) or True,
    )

    # 1. Empty token -> no reply scheduled
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "")
    resp1 = client.post(
        "/api/v1/gateway/telegram/webhook",
        json={"update_id": 20002, "message": {"chat": {"id": 777}, "text": "/start"}},
    )
    assert resp1.status_code == 200
    assert sent == []

    # 2. Non-empty token + duplicate update_id -> only first sends reply
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "live-token")
    dup_payload = {"update_id": 20003, "message": {"chat": {"id": 777}, "text": "/start"}}
    resp2 = client.post("/api/v1/gateway/telegram/webhook", json=dup_payload)
    resp3 = client.post("/api/v1/gateway/telegram/webhook", json=dup_payload)
    assert resp2.status_code == 200
    assert resp3.status_code == 200
    assert "duplikat" in resp3.json()["result"]
    assert len(sent) == 1
    assert sent[0][0] == 777

    # 3. Non-int chat_id -> no reply scheduled
    resp4 = client.post(
        "/api/v1/gateway/telegram/webhook",
        json={"update_id": 20004, "message": {"chat": {"id": "not-int"}, "text": "/start"}},
    )
    assert resp4.status_code == 200
    assert len(sent) == 1


def test_gateway_router_wires_shared_key_pool(client, monkeypatch):
    from rezekify.agent.orchestrator import AgentOrchestrator
    from rezekify.api.deps import get_gemini_key_pool
    from rezekify.api.v1 import gateway_router
    from rezekify.gateway.telegram_bot import clear_dedup_cache

    clear_dedup_cache()
    init_kwargs = {}
    orig_gateway = gateway_router.TelegramGateway

    def spy_gateway(**kwargs):
        init_kwargs.update(kwargs)
        return orig_gateway(**kwargs)

    monkeypatch.setattr(gateway_router, "TelegramGateway", spy_gateway)

    resp = client.post(
        "/api/v1/gateway/telegram/webhook",
        json={"update_id": 20005, "message": {"chat": {"id": 12345}, "text": "/start"}},
    )
    assert resp.status_code == 200
    assert isinstance(init_kwargs.get("orchestrator"), AgentOrchestrator)
    assert init_kwargs["orchestrator"].key_pool is get_gemini_key_pool()





