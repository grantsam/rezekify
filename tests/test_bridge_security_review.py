"""Security-review fixes: quota on Muse path, bridge rate limit, media
disposition, 32-char secret floor, off-event-loop polling."""

import base64
import hashlib
import hmac
import io
import threading
import time
import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from pydantic import ValidationError
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.core.bridge_auth import bridge_enabled, sign_bridge_request
from rezekify.core.config import Settings, settings
from rezekify.core.security import create_access_token
from rezekify.db.models import (
    Account,
    AccountType,
    AIProvider,
    AiJob,
    Base,
    Category,
    CategoryType,
    PlatformDailyAIUsage,
    User,
    UserDailyAIUsage,
    UserSettings,
)
from rezekify.services.bridge_jobs import claim_next_job, complete_job, enqueue_job

SECRET = "test-bridge-secret-0123456789abcdef"  # 35 chars (>= 32 floor)


@pytest.fixture(scope="function")
def db_engine(tmp_path):
    """Per-test WAL file SQLite so concurrent threads never share a StaticPool connection."""
    engine = create_engine(
        f"sqlite:///{tmp_path}/bridge_sec.db",
        connect_args={"check_same_thread": False, "timeout": 30},
    )

    @event.listens_for(engine, "connect")
    def _pragmas(conn, _rec):
        cur = conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA busy_timeout=30000")
        cur.close()

    Base.metadata.create_all(bind=engine)
    try:
        yield engine
    finally:
        Base.metadata.drop_all(bind=engine)
        engine.dispose()


@pytest.fixture(autouse=True)
def override_db(db_engine):
    maker = sessionmaker(autocommit=False, autoflush=False, bind=db_engine)

    def _get_db():
        session = maker()
        try:
            yield session
        finally:
            session.close()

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
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 10)


@pytest.fixture
def muse_user(db_session, sample_user):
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
            UserSettings(
                user_id=sample_user.id,
                ai_provider=AIProvider.SYSTEM,
                ai_model="muse",
                is_custom_ai_enabled=False,
            ),
        ]
    )
    db_session.commit()
    return sample_user, account


def _auth(user):
    return {"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"}


def _usage_counts(db_session):
    db_session.expire_all()
    user_rows = db_session.query(UserDailyAIUsage).all()
    platform_rows = db_session.query(PlatformDailyAIUsage).all()
    return (
        sum(int(r.request_count or 0) for r in user_rows),
        sum(int(r.request_count or 0) for r in platform_rows),
    )


def _post_modality(client, user, modality):
    if modality == "text":
        return client.post(
            "/api/v1/dashboard/ai-chat",
            json={"message": "beli kopi 20rb pakai Tunai"},
            headers=_auth(user),
        )
    if modality == "receipt":
        buf = io.BytesIO()
        Image.new("RGB", (2, 2), (255, 255, 255)).save(buf, format="JPEG")
        return client.post(
            "/api/v1/dashboard/ai-receipt",
            files={"file": ("receipt.jpg", io.BytesIO(buf.getvalue()), "image/jpeg")},
            data={"message": "catat struk ini"},
            headers=_auth(user),
        )
    return client.post(
        "/api/v1/dashboard/ai-voice",
        files={
            "file": (
                "voice.webm",
                io.BytesIO(b"\x1a\x45\xdf\xa3fake-webm-audio-bytes"),
                "audio/webm",
            )
        },
        data={"message": ""},
        headers=_auth(user),
    )


# --- 4. quota on the Muse path ----------------------------------------------


@pytest.mark.parametrize("modality", ["text", "receipt", "voice"])
def test_muse_quota_exhausted_rejects_before_enqueue(
    bridge_on, db_session, muse_user, modality
):
    user, _ = muse_user
    user.custom_daily_ai_limit = 0
    db_session.commit()
    res = _post_modality(TestClient(app), user, modality)
    assert res.status_code == 429, res.text
    assert db_session.query(AiJob).count() == 0


def test_muse_fallback_refunds_quota(bridge_on, db_session, muse_user):
    """Queue-full fallback must refund the reserved unit."""
    user, _ = muse_user
    for i in range(5):
        other = User(
            email=f"quota_filler_{i}@rezekify.local",
            password_hash="test_hash",
            full_name=f"Filler {i}",
            monthly_cycle_day=1,
        )
        db_session.add(other)
        db_session.commit()
        enqueue_job(
            db_session,
            user_id=other.id,
            kind="chat",
            payload={"system_prompt": "s", "text": "x"},
            idempotency_key=f"quota-filler-{i}",
        )
    res = _post_modality(TestClient(app), user, "text")
    assert res.status_code == 200, res.text
    assert res.json()["bridge_fallback"] is True
    assert _usage_counts(db_session) == (0, 0)


def test_muse_success_consumes_quota(bridge_on, db_session, db_engine, muse_user):
    user, _ = muse_user

    def _listener():
        session = sessionmaker(bind=db_engine)()
        try:
            deadline = time.time() + 8
            job = None
            while time.time() < deadline:
                job = claim_next_job(session, lease_seconds=120)
                if job is not None:
                    break
                time.sleep(0.1)
            assert job is not None
            complete_job(
                session,
                job.id,
                {"status": "done", "raw": '{"final_response": "ok"}'},
            )
        finally:
            session.close()

    thread = threading.Thread(target=_listener, daemon=True)
    thread.start()
    res = _post_modality(TestClient(app), user, "text")
    thread.join(timeout=10)
    assert res.status_code == 200, res.text
    assert res.json()["bridge_fallback"] is False
    assert _usage_counts(db_session) == (1, 1)


# --- 6. bridge rate limiting -------------------------------------------------


def _bridge_headers(method, path, secret=SECRET):
    ts = int(time.time())
    nonce = uuid.uuid4().hex
    return {
        "X-Bridge-Timestamp": str(ts),
        "X-Bridge-Nonce": nonce,
        "X-Bridge-Signature": sign_bridge_request(secret, method, path, b"", ts, nonce),
    }


def test_bridge_anon_flood_429_but_legit_listener_still_passes(
    bridge_on, db_session
):
    client = TestClient(app)
    path = "/api/v1/bridge/next?wait=0"
    statuses = [
        client.get(path, headers=_bridge_headers("GET", path, secret="wrong-secret"))
        .status_code
        for _ in range(70)
    ]
    assert 429 in statuses, statuses
    # Same source IP: a validly signed listener request is not blocked by
    # the anonymous-failure bucket.
    ok = client.get(path, headers=_bridge_headers("GET", path))
    assert ok.status_code == 200, ok.text
    assert ok.json() == {"job": None}


def test_bridge_legit_burst_passes(bridge_on, db_session):
    client = TestClient(app)
    path = "/api/v1/bridge/next?wait=0"
    for _ in range(20):
        res = client.get(path, headers=_bridge_headers("GET", path))
        assert res.status_code == 200, res.text


# --- 7. media disposition ----------------------------------------------------


def test_media_attachment_and_no_store(bridge_on, db_session, muse_user):
    user, _ = muse_user
    media = b"\xff\xd8\xff\xe0fake-jpeg"
    job = enqueue_job(
        db_session,
        user_id=user.id,
        kind="receipt",
        payload={
            "text": "struk",
            "media_b64": base64.b64encode(media).decode(),
            "media_mime": "image/jpeg",
        },
        idempotency_key="media-disposition",
    )
    claim_next_job(db_session, lease_seconds=120)
    exp = int(time.time()) + 180
    sig = hmac.new(
        SECRET.encode(), f"media.{job.id}.{exp}".encode(), hashlib.sha256
    ).hexdigest()
    res = TestClient(app).get(
        f"/api/v1/bridge/jobs/{job.id}/media?exp={exp}&sig={sig}"
    )
    assert res.status_code == 200, res.text
    assert res.content == media
    assert "attachment" in res.headers.get("content-disposition", "")
    assert "no-store" in res.headers.get("cache-control", "")


# --- 8. secret floor 32 ------------------------------------------------------


def test_secret_floor_32(monkeypatch):
    for name in ("EXHIBITION_MODE", "BRIDGE_HMAC_SECRET"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(ValidationError):
        Settings(_env_file=None, EXHIBITION_MODE=True, BRIDGE_HMAC_SECRET="x" * 31)
    cfg = Settings(_env_file=None, EXHIBITION_MODE=True, BRIDGE_HMAC_SECRET="x" * 32)
    assert len(cfg.BRIDGE_HMAC_SECRET) == 32


def test_bridge_disabled_below_32(monkeypatch):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", True)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", "x" * 31)
    assert bridge_enabled() is False
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", "x" * 32)
    assert bridge_enabled() is True


# --- 5. polling off the event loop -------------------------------------------


def test_poll_intervals_and_fresh_session_helpers(db_session, db_engine, muse_user):
    from rezekify.api.v1 import bridge_router
    from rezekify.services import bridge_visitor

    assert bridge_router.POLL_INTERVAL_SECONDS == 0.5
    assert bridge_visitor.POLL_INTERVAL_SECONDS == 0.5

    user, _ = muse_user
    job = enqueue_job(
        db_session,
        user_id=user.id,
        kind="chat",
        payload={"system_prompt": "kopilot", "text": "PENGGUNA: halo"},
        idempotency_key="poll-helper",
    )
    status, result_json, claimed_by_room = bridge_visitor._poll_job_snapshot(
        db_engine, job.id
    )
    assert status == "queued"
    assert result_json is None
    assert claimed_by_room is None

    generation = bridge_router._register_listener(db_engine, "Pameran-AAAA", 60)
    outcome, payload = bridge_router._poll_next_once(
        db_engine, "Pameran-AAAA", generation
    )
    assert outcome == "job"
    assert payload["job_id"] == str(job.id)
    assert payload["kind"] == "chat"
    assert payload["system_prompt"] == "kopilot"

    # Same room reconnecting supersedes the older poll.
    bridge_router._register_listener(db_engine, "Pameran-AAAA", 60)
    outcome, payload = bridge_router._poll_next_once(
        db_engine, "Pameran-AAAA", generation
    )
    assert outcome == "superseded"
    assert payload is None
