"""Bridge router: long-poll /next, signed media, /result raw protocol v2."""

import base64
import hashlib
import hmac
import json
import threading
import time
import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.core.bridge_auth import sign_bridge_request
from rezekify.core.config import settings
from rezekify.db.models import (
    Account,
    AccountType,
    AiJob,
    Category,
    CategoryType,
    DraftStatus,
    TransactionDraft,
)
from rezekify.services.bridge_jobs import claim_next_job, enqueue_job, get_job

SECRET = "test-bridge-secret-0123456789abcdef"


@pytest.fixture(autouse=True)
def override_db(db_session):
    def _get_db():
        yield db_session

    old = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = _get_db
    try:
        yield
    finally:
        if old is not None:
            app.dependency_overrides[get_db] = old
        else:
            app.dependency_overrides.pop(get_db, None)


@pytest.fixture
def bridge_on(monkeypatch):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", True)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", SECRET)


@pytest.fixture
def funded(db_session, sample_user):
    account = Account(
        user_id=sample_user.id,
        name="Tunai",
        account_type=AccountType.CASH,
        current_balance=Decimal("1000000.00"),
        is_active=True,
    )
    db_session.add_all(
        [
            account,
            Category(
                user_id=sample_user.id,
                name="Makanan & Minuman",
                category_type=CategoryType.EXPENSE,
            ),
            Category(
                user_id=sample_user.id, name="Gaji", category_type=CategoryType.INCOME
            ),
        ]
    )
    db_session.commit()
    db_session.refresh(account)
    return sample_user, account


def _headers(method, path, body=b""):
    ts = int(time.time())
    nonce = uuid.uuid4().hex
    return {
        "X-Bridge-Timestamp": str(ts),
        "X-Bridge-Nonce": nonce,
        "X-Bridge-Signature": sign_bridge_request(SECRET, method, path, body, ts, nonce),
    }


def _enqueue_text(db_session, user, key="router-1"):
    return enqueue_job(
        db_session,
        user_id=user.id,
        kind="chat",
        payload={
            "system_prompt": "Anda adalah Rezekify Autonomous Cognitive Financial Copilot.",
            "text": "PENGGUNA: beli kopi 20rb pakai Tunai",
        },
        idempotency_key=key,
    )


def test_next_empty_wait_zero_returns_null(bridge_on):
    client = TestClient(app)
    res = client.get(
        "/api/v1/bridge/next?wait=0", headers=_headers("GET", "/api/v1/bridge/next?wait=0")
    )
    assert res.status_code == 200
    assert res.json() == {"job": None}


def test_next_claims_job_without_user_identity(bridge_on, db_session, funded):
    user, _ = funded
    job = _enqueue_text(db_session, user)
    client = TestClient(app)
    res = client.get(
        "/api/v1/bridge/next?wait=0", headers=_headers("GET", "/api/v1/bridge/next?wait=0")
    )
    assert res.status_code == 200
    payload = res.json()["job"]
    assert payload["job_id"] == str(job.id)
    assert payload["kind"] == "chat"
    assert payload["text"] == "PENGGUNA: beli kopi 20rb pakai Tunai"
    assert "Copilot" in payload["system_prompt"]
    assert "context" not in payload
    assert payload["lease_expires_at"]
    assert "user_id" not in res.text
    assert str(user.id) not in res.text
    assert get_job(db_session, job.id).status == "claimed"


def test_next_waits_and_answers_when_job_arrives(bridge_on, db_session, funded):
    user, _ = funded
    result = {}

    def listener():
        client = TestClient(app)
        res = client.get(
            "/api/v1/bridge/next?wait=5",
            headers=_headers("GET", "/api/v1/bridge/next?wait=5"),
        )
        result["json"] = res.json()

    thread = threading.Thread(target=listener)
    thread.start()
    time.sleep(0.5)
    job = _enqueue_text(db_session, user, key="router-wait")
    thread.join(timeout=10)
    assert not thread.is_alive()
    assert result["json"]["job"]["job_id"] == str(job.id)


def test_new_listener_supersedes_old(bridge_on):
    result = {}

    def old_listener():
        client = TestClient(app)
        res = client.get(
            "/api/v1/bridge/next?wait=5",
            headers=_headers("GET", "/api/v1/bridge/next?wait=5"),
        )
        result["json"] = res.json()

    thread = threading.Thread(target=old_listener)
    thread.start()
    time.sleep(0.5)
    client = TestClient(app)
    res = client.get(
        "/api/v1/bridge/next?wait=0", headers=_headers("GET", "/api/v1/bridge/next?wait=0")
    )
    assert res.json() == {"job": None}
    thread.join(timeout=10)
    assert not thread.is_alive()
    assert result["json"] == {"job": None, "superseded": True}


def test_media_signed_url_roundtrip_and_bad_sig(bridge_on, db_session, funded):
    user, _ = funded
    media = b"\xff\xd8\xff fake-jpeg"
    job = enqueue_job(
        db_session,
        user_id=user.id,
        kind="receipt",
        payload={
            "text": "catat struk ini",
            "media_b64": base64.b64encode(media).decode(),
            "media_mime": "image/jpeg",
        },
        idempotency_key="router-media",
    )
    client = TestClient(app)
    res = client.get(
        "/api/v1/bridge/next?wait=0", headers=_headers("GET", "/api/v1/bridge/next?wait=0")
    )
    payload = res.json()["job"]
    assert payload["job_id"] == str(job.id)
    assert payload["media_mime"] == "image/jpeg"
    media_url = payload["media_url"]
    assert media_url.startswith(f"/api/v1/bridge/jobs/{job.id}/media?")

    ok = client.get(media_url)
    assert ok.status_code == 200
    assert ok.content == media
    assert ok.headers["content-type"].startswith("image/jpeg")

    bad = client.get(media_url.split("sig=")[0] + "sig=" + "0" * 64)
    assert bad.status_code == 403

    past_exp = int(time.time()) - 10
    sig = hmac.new(
        SECRET.encode(), f"media.{job.id}.{past_exp}".encode(), hashlib.sha256
    ).hexdigest()
    expired = client.get(f"/api/v1/bridge/jobs/{job.id}/media?exp={past_exp}&sig={sig}")
    assert expired.status_code == 403


def _claimed_job(db_session, user, key):
    job = _enqueue_text(db_session, user, key=key)
    claim_next_job(db_session, lease_seconds=120)
    return job


def _post_result(client, job_id, body_dict):
    body = json.dumps(body_dict).encode()
    path = f"/api/v1/bridge/jobs/{job_id}/result"
    return client.post(
        path,
        content=body,
        headers={**_headers("POST", path, body), "Content-Type": "application/json"},
    )


def test_result_done_stores_raw_no_draft_in_router(
    bridge_on, db_session, funded
):
    """Router only stores the raw protocol; drafts are the orchestrator's."""
    user, account = funded
    job = _claimed_job(db_session, user, "result-done")
    client = TestClient(app)
    raw = json.dumps(
        {
            "thought": "catat",
            "tool_call": {
                "name": "record_transaction",
                "arguments": {
                    "action": "expense",
                    "amount": 20000,
                    "account_name": "Tunai",
                    "category_name": "Makanan & Minuman",
                    "description": "kopi",
                },
            },
        }
    )
    res = _post_result(client, job.id, {"status": "done", "raw": raw})
    assert res.status_code == 200
    assert res.json() == {"ok": True, "status": "done"}
    assert db_session.query(TransactionDraft).count() == 0
    db_session.expire_all()
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")
    stored = get_job(db_session, job.id)
    assert stored.status == "done"
    assert stored.payload_json is None
    assert json.loads(stored.result_json) == {"status": "done", "raw": raw}

    duplicate = _post_result(
        client, job.id, {"status": "done", "raw": '{"final_response": "lagi"}'}
    )
    assert duplicate.status_code == 409
    assert db_session.query(TransactionDraft).count() == 0


@pytest.mark.parametrize(
    "body",
    [
        {"status": "done", "raw": "bukan json"},
        {"status": "done", "raw": "[1, 2, 3]"},
        {"status": "done", "raw": ""},
        {"status": "done", "raw": 123},
        {"status": "done"},
        # Old extraction protocol is no longer accepted.
        {
            "status": "done",
            "reply": "Draf dibuat.",
            "extraction": {"action": "expense", "amount": "20000"},
        },
        # Reserved backend actions cannot be spoofed by the agent.
        {"status": "done", "raw": '{"action": "shared_error"}'},
    ],
)
def test_result_malformed_raw_422_job_failed(bridge_on, db_session, funded, body):
    user, _ = funded
    job = _claimed_job(db_session, user, f"result-malformed-{uuid.uuid4().hex}")
    client = TestClient(app)
    res = _post_result(client, job.id, body)
    assert res.status_code == 422
    assert db_session.query(TransactionDraft).count() == 0
    stored = get_job(db_session, job.id)
    assert stored.status == "failed"
    assert stored.payload_json is None


def test_result_oversized_raw_422(bridge_on, db_session, funded):
    user, _ = funded
    job = _claimed_job(db_session, user, "result-oversized-raw")
    client = TestClient(app)
    raw = json.dumps({"final_response": "x" * 21000})
    res = _post_result(client, job.id, {"status": "done", "raw": raw})
    assert res.status_code == 422
    assert get_job(db_session, job.id).status == "failed"


def test_result_failed_and_unclaimed_conflict(bridge_on, db_session, funded):
    user, _ = funded
    queued = _enqueue_text(db_session, user, key="result-queued")
    client = TestClient(app)
    res = _post_result(client, queued.id, {"status": "failed", "reason": "x"})
    assert res.status_code == 409

    claim_next_job(db_session, lease_seconds=120)
    res = _post_result(client, queued.id, {"status": "failed", "reason": "nope"})
    assert res.status_code == 200
    assert res.json() == {"ok": True, "status": "failed"}
    assert get_job(db_session, queued.id).status == "failed"


def test_result_done_final_response_raw(bridge_on, db_session, funded):
    user, _ = funded
    job = _claimed_job(db_session, user, "result-chat")
    client = TestClient(app)
    res = _post_result(
        client,
        job.id,
        {"status": "done", "raw": '{"final_response": "Halo, catat apa?"}'},
    )
    assert res.status_code == 200
    assert db_session.query(TransactionDraft).count() == 0
    assert get_job(db_session, job.id).status == "done"


def test_mode_off_bridge_404(monkeypatch, db_session, funded):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", False)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", SECRET)
    user, _ = funded
    job = _enqueue_text(db_session, user, key="mode-off")
    client = TestClient(app)
    res = client.get(
        "/api/v1/bridge/next?wait=0", headers=_headers("GET", "/api/v1/bridge/next?wait=0")
    )
    assert res.status_code == 404
    media = client.get(f"/api/v1/bridge/jobs/{job.id}/media?exp=9999999999&sig={'0' * 64}")
    assert media.status_code == 404


def test_bridge_exempt_from_gateway_secret(bridge_on, monkeypatch):
    monkeypatch.setattr(settings, "GATEWAY_SECRET", "gateway-secret")
    client = TestClient(app)
    res = client.get(
        "/api/v1/bridge/next?wait=0", headers=_headers("GET", "/api/v1/bridge/next?wait=0")
    )
    assert res.status_code == 200
    other = client.get("/api/v1/dashboard/summary")
    assert other.status_code == 403


def test_next_unsigned_401(bridge_on):
    client = TestClient(app)
    assert client.get("/api/v1/bridge/next?wait=0").status_code == 401


def test_ai_job_row_count_sanity(db_session, funded):
    user, _ = funded
    _enqueue_text(db_session, user, key="sanity")
    assert db_session.query(AiJob).count() == 1
