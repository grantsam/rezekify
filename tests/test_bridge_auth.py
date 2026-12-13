"""Bridge HMAC auth dependency: valid, wrong, stale, replay, mode off."""

import time
import uuid

import pytest
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient

from rezekify.core.bridge_auth import require_bridge_hmac, sign_bridge_request
from rezekify.core.config import settings
from rezekify.db.session import get_db

SECRET = "test-bridge-secret-0123456789abcdef"


@pytest.fixture
def _db_override(db_session):
    # Nonces live in the DB now; the standalone app needs a session.
    return db_session


def _make_client(db_session=None):
    app = FastAPI()
    if db_session is not None:
        def _get_db():
            yield db_session

        app.dependency_overrides[get_db] = _get_db

    @app.get("/bridge/next", dependencies=[Depends(require_bridge_hmac)])
    def bridge_next():
        return {"job": None}

    @app.post("/bridge/jobs/{job_id}/result", dependencies=[Depends(require_bridge_hmac)])
    async def bridge_result(job_id: str, request: Request):
        return {"ok": True, "body": (await request.body()).decode()}

    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def bridge_on(monkeypatch):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", True)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", SECRET)


def _headers(method, path, body=b"", timestamp=None, nonce=None, secret=SECRET):
    ts = int(time.time()) if timestamp is None else timestamp
    nonce = nonce or uuid.uuid4().hex
    return {
        "X-Bridge-Timestamp": str(ts),
        "X-Bridge-Nonce": nonce,
        "X-Bridge-Signature": sign_bridge_request(secret, method, path, body, ts, nonce),
    }


def test_valid_signature_get_and_post(bridge_on, _db_override):
    client = _make_client(_db_override)
    res = client.get("/bridge/next", headers=_headers("GET", "/bridge/next"))
    assert res.status_code == 200

    body = b'{"status": "done"}'
    path = "/bridge/jobs/abc/result"
    res = client.post(
        path,
        content=body,
        headers={**_headers("POST", path, body), "Content-Type": "application/json"},
    )
    assert res.status_code == 200
    assert res.json()["body"] == body.decode()


def test_wrong_signature_rejected(bridge_on, _db_override):
    client = _make_client(_db_override)
    headers = _headers("GET", "/bridge/next", secret="wrong-secret")
    assert client.get("/bridge/next", headers=headers).status_code == 401


def test_missing_headers_rejected(bridge_on, _db_override):
    client = _make_client(_db_override)
    assert client.get("/bridge/next").status_code == 401


def test_stale_timestamp_rejected(bridge_on, _db_override):
    client = _make_client(_db_override)
    stale = int(time.time()) - 301
    headers = _headers("GET", "/bridge/next", timestamp=stale)
    assert client.get("/bridge/next", headers=headers).status_code == 401


def test_nonce_replay_rejected(bridge_on, _db_override):
    client = _make_client(_db_override)
    headers = _headers("GET", "/bridge/next", nonce=uuid.uuid4().hex)
    assert client.get("/bridge/next", headers=headers).status_code == 200
    assert client.get("/bridge/next", headers=headers).status_code == 401


def test_mode_off_is_404(monkeypatch, _db_override):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", False)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", SECRET)
    client = _make_client(_db_override)
    headers = _headers("GET", "/bridge/next")
    assert client.get("/bridge/next", headers=headers).status_code == 404


def test_empty_secret_is_404(monkeypatch, _db_override):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", True)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", "")
    client = _make_client(_db_override)
    headers = _headers("GET", "/bridge/next")
    assert client.get("/bridge/next", headers=headers).status_code == 404
