"""Regression tests for independent review of the Muse long-poll bridge.

Multi-worker correctness (DB-level queue/nonce/listener-cap/transitions),
concurrent duplicate results, late results, malformed raw results,
payload/media lifetime, Telegram Muse handling, burst limit, secret
gating, and HMAC/config hardening.
"""

import base64
import hashlib
import hmac
import json
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, event
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.api.v1.settings_router import (
    _build_ai_settings_response,
    switch_user_active_model,
)
from rezekify.core.bridge_auth import sign_bridge_request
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
    TransactionDraft,
    User,
    UserSettings,
)
from rezekify.gateway.telegram_bot import TelegramGateway
from rezekify.services.bridge_jobs import (
    QueueFull,
    UserJobActive,
    claim_next_job,
    enqueue_job,
    expire_stale_jobs,
    get_job,
)
from rezekify.services.shared_ai import build_shared_model_options, is_muse_model_active

SECRET = "test-bridge-secret-0123456789abcdef"


@pytest.fixture(scope="function")
def db_engine(tmp_path):
    """Per-test WAL file SQLite so concurrent threads never share a StaticPool connection."""
    engine = _file_engine(tmp_path)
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
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 85)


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


def _headers(method, path_with_query, body=b"", timestamp=None, nonce=None):
    ts = int(time.time()) if timestamp is None else timestamp
    nonce = nonce or uuid.uuid4().hex
    return {
        "X-Bridge-Timestamp": str(ts),
        "X-Bridge-Nonce": nonce,
        "X-Bridge-Signature": sign_bridge_request(
            SECRET, method, path_with_query, body, ts, nonce
        ),
    }


def _enqueue(db_session, user, key, payload=None):
    return enqueue_job(
        db_session,
        user_id=user.id,
        kind="chat",
        payload=payload
        or {"system_prompt": "kopilot", "text": "PENGGUNA: beli kopi 20rb pakai Tunai"},
        idempotency_key=key,
    )


def _claimed(db_session, user, key):
    job = _enqueue(db_session, user, key)
    claim_next_job(db_session, lease_seconds=120)
    return job


def _post_result(client, job_id, body_dict=None, raw=None):
    body = raw if raw is not None else json.dumps(body_dict).encode()
    path = f"/api/v1/bridge/jobs/{job_id}/result"
    return client.post(
        path,
        content=body,
        headers={**_headers("POST", path, body), "Content-Type": "application/json"},
    )


def _extraction(**over):
    """A v2 result body whose raw is extraction JSON."""
    base = {
        "action": "expense",
        "amount": "20000",
        "account_name": "Tunai",
        "category_name": "Makanan & Minuman",
        "note": "kopi",
    }
    base.update(over)
    return {"status": "done", "raw": json.dumps(base)}


def _file_engine(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path}/bridge.db",
        connect_args={"check_same_thread": False, "timeout": 30},
    )

    @event.listens_for(engine, "connect")
    def _pragmas(conn, _rec):
        cur = conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA busy_timeout=30000")
        cur.close()

    Base.metadata.create_all(bind=engine)
    return engine


def _seed_file_db(engine):
    session = sessionmaker(bind=engine)()
    user = User(
        email="file_user@rezekify.local",
        password_hash="test_hash",
        full_name="File User",
        monthly_cycle_day=1,
    )
    session.add(user)
    session.commit()
    session.add_all(
        [
            Account(
                user_id=user.id,
                name="Tunai",
                account_type=AccountType.CASH,
                current_balance=Decimal("1000000.00"),
                is_active=True,
            ),
            Category(
                user_id=user.id,
                name="Makanan & Minuman",
                category_type=CategoryType.EXPENSE,
            ),
        ]
    )
    session.commit()
    user_id = user.id
    session.close()
    return user_id


# --- CRITICAL a/b: DB-level queue invariants -------------------------------


def test_partial_unique_index_one_active_job_per_user(db_session, sample_user):
    db_session.add(AiJob(user_id=sample_user.id, kind="text", idempotency_key="u1"))
    db_session.commit()
    db_session.add(
        AiJob(
            user_id=sample_user.id,
            kind="chat",
            idempotency_key="u2",
            status="claimed",
        )
    )
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()
    # Terminal + active is allowed.
    db_session.add(
        AiJob(
            user_id=sample_user.id, kind="text", idempotency_key="u3", status="done"
        )
    )
    db_session.commit()


def test_enqueue_sets_deadline(db_session, sample_user, monkeypatch):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 85)
    before = datetime.now(timezone.utc)
    job = _enqueue(db_session, sample_user, "deadline-1")
    after = datetime.now(timezone.utc)
    deadline = job.deadline_at
    if deadline.tzinfo is None:
        deadline = deadline.replace(tzinfo=timezone.utc)
    assert before + timedelta(seconds=84) <= deadline <= after + timedelta(seconds=86)


def test_enqueue_concurrent_same_user_and_queue_cap(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "BRIDGE_QUEUE_MAX", 5)
    engine = _file_engine(tmp_path)
    maker = sessionmaker(bind=engine)
    seed = maker()
    users = []
    for i in range(9):
        u = User(
            email=f"conc_{i}@rezekify.local",
            password_hash="h",
            full_name=f"Conc {i}",
            monthly_cycle_day=1,
        )
        seed.add(u)
        seed.commit()
        users.append(u.id)
    seed.close()

    barrier = threading.Barrier(9)
    outcomes = []

    def worker(idx, user_id):
        session = maker()
        try:
            barrier.wait(timeout=10)
            enqueue_job(
                session,
                user_id=user_id,
                kind="chat",
                payload={"text": "x"},
                idempotency_key=f"conc-{idx}",
            )
            outcomes.append("ok")
        except UserJobActive:
            outcomes.append("user_active")
        except QueueFull:
            outcomes.append("queue_full")
        finally:
            session.close()

    # Two threads for users[0], one each for 7 others: 9 attempts, cap 5.
    assignments = [users[0], users[0]] + users[1:8]
    threads = [
        threading.Thread(target=worker, args=(i, uid))
        for i, uid in enumerate(assignments)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    assert not any(t.is_alive() for t in threads)
    assert outcomes.count("ok") == 5
    assert outcomes.count("queue_full") + outcomes.count("user_active") == 4
    check = maker()
    active = (
        check.query(AiJob)
        .filter(AiJob.status.in_(("queued", "claimed")))
        .all()
    )
    assert len(active) == 5
    assert len({j.user_id for j in active}) == 5
    check.close()
    engine.dispose()


# --- CRITICAL c/d: nonce + generation in DB --------------------------------


def test_nonce_replay_across_sessions_and_future_timestamp_expiry(
    bridge_on, db_session, db_engine
):
    client = TestClient(app)
    path = "/api/v1/bridge/next?wait=0"
    future_ts = int(time.time()) + 300
    headers = _headers("GET", path, timestamp=future_ts)
    assert client.get(path, headers=headers).status_code == 200
    # Replay with the same headers must be rejected from the DB record,
    # whose expiry is timestamp+300 (not receive-time+300).
    from rezekify.db.models import BridgeNonce

    row = db_session.query(BridgeNonce).one()
    expires = row.expires_at
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    assert int(expires.timestamp()) == future_ts + 300
    assert client.get(path, headers=headers).status_code == 401


def test_listener_slots_shared_across_sessions(db_session, db_engine):
    from rezekify.services.bridge_jobs import (
        ListenerCapReached,
        listener_is_current,
        register_listener,
        release_listener,
    )

    other = sessionmaker(bind=db_engine)()
    try:
        gen_a = register_listener(db_session, "Pameran-AAAA", ttl_seconds=60)
        assert listener_is_current(other, "Pameran-AAAA", gen_a)
        # Same room reconnect supersedes its own slot, no second slot.
        gen_b = register_listener(other, "Pameran-AAAA", ttl_seconds=60)
        assert gen_b != gen_a
        assert not listener_is_current(db_session, "Pameran-AAAA", gen_a)
        assert listener_is_current(db_session, "Pameran-AAAA", gen_b)
        # A superseded poll cannot release the replacement's slot.
        assert release_listener(db_session, "Pameran-AAAA", gen_a) is False
        assert listener_is_current(db_session, "Pameran-AAAA", gen_b)
        # Fill the remaining slots; a sixth distinct room is rejected.
        for i in range(4):
            register_listener(other, f"Pameran-{i:04X}", ttl_seconds=60)
        with pytest.raises(ListenerCapReached):
            register_listener(db_session, "Pameran-FFFF", ttl_seconds=60)
        # Anonymous is one slot of its own, also capped.
        with pytest.raises(ListenerCapReached):
            register_listener(db_session, None, ttl_seconds=60)
        assert release_listener(db_session, "Pameran-AAAA", gen_b) is True
        gen_anon = register_listener(db_session, None, ttl_seconds=60)
        assert listener_is_current(other, None, gen_anon)
    finally:
        other.close()


def test_signature_covers_query_string(bridge_on):
    client = TestClient(app)
    # Signed without query -> rejected when query present.
    bad = _headers("GET", "/api/v1/bridge/next")
    assert client.get("/api/v1/bridge/next?wait=0", headers=bad).status_code == 401
    good = _headers("GET", "/api/v1/bridge/next?wait=0")
    assert client.get("/api/v1/bridge/next?wait=0", headers=good).status_code == 200
    # Tampered query value -> rejected.
    tampered = _headers("GET", "/api/v1/bridge/next?wait=0")
    assert (
        client.get("/api/v1/bridge/next?wait=55", headers=tampered).status_code == 401
    )


def test_non_ascii_signature_401_not_500(bridge_on):
    client = TestClient(app, raise_server_exceptions=False)
    headers = _headers("GET", "/api/v1/bridge/next?wait=0")
    headers["X-Bridge-Signature"] = b"\xe9" * 64  # latin-1 on the wire
    res = client.get("/api/v1/bridge/next?wait=0", headers=headers)
    assert res.status_code == 401


def test_oversized_result_body_413_before_processing(bridge_on, db_session, funded):
    user, _ = funded
    job = _claimed(db_session, user, "oversized")
    client = TestClient(app, raise_server_exceptions=False)
    body = json.dumps({"status": "done", "reply": "x" * 70000}).encode()
    path = f"/api/v1/bridge/jobs/{job.id}/result"
    res = client.post(
        path,
        content=body,
        headers={**_headers("POST", path, body), "Content-Type": "application/json"},
    )
    assert res.status_code == 413
    assert get_job(db_session, job.id).status == "claimed"


# --- 2: concurrent duplicate result -> exactly one winner ------------------


def test_concurrent_duplicate_result_one_wins_no_router_draft(tmp_path, bridge_on, monkeypatch):
    engine = _file_engine(tmp_path)
    user_id = _seed_file_db(engine)
    maker = sessionmaker(bind=engine)
    seed = maker()
    job = enqueue_job(
        seed,
        user_id=user_id,
        kind="chat",
        payload={"system_prompt": "kopilot", "text": "PENGGUNA: beli kopi"},
        idempotency_key="conc-result",
    )
    claim_next_job(seed, lease_seconds=120)
    job_id = job.id
    seed.close()

    def _get_db_file():
        session = maker()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = _get_db_file
    barrier = threading.Barrier(2)
    statuses = []

    def worker():
        client = TestClient(app, raise_server_exceptions=False)
        barrier.wait(timeout=10)
        res = _post_result(client, job_id, _extraction())
        statuses.append(res.status_code)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    assert sorted(statuses) == [200, 409]
    check = maker()
    # The router never creates drafts; the orchestrator does, once,
    # from the single stored raw result.
    assert check.query(TransactionDraft).count() == 0
    stored = check.query(AiJob).filter(AiJob.id == job_id).one()
    assert stored.status == "done"
    assert stored.draft_id is None
    assert stored.payload_json is None
    assert json.loads(stored.result_json)["raw"]
    check.close()
    engine.dispose()


# --- 3: late result after visitor timeout ----------------------------------


def test_late_result_after_timeout_expired_claimed_409(
    bridge_on, db_session, db_engine, funded, monkeypatch
):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 1)
    user, _ = funded
    db_session.add(
        UserSettings(
            user_id=user.id,
            ai_provider=AIProvider.SYSTEM,
            ai_model="muse",
            is_custom_ai_enabled=False,
        )
    )
    db_session.commit()
    client = TestClient(app)
    auth = {"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"}

    result = {}

    def visitor():
        res = client.post(
            "/api/v1/dashboard/ai-chat",
            json={"message": "beli kopi 20rb pakai Tunai"},
            headers=auth,
        )
        result["json"] = res.json()

    thread = threading.Thread(target=visitor, daemon=True)
    thread.start()
    # Claim the job while the visitor waits, then let the visitor time out.
    job = None
    claim_session = sessionmaker(bind=db_engine)()
    try:
        deadline = time.time() + 5
        while time.time() < deadline:
            job = claim_next_job(claim_session, lease_seconds=120)
            if job is not None:
                break
            time.sleep(0.05)
        assert job is not None
        job_id = job.id
    finally:
        claim_session.close()
        thread.join(timeout=10)
    assert result["json"]["bridge_fallback"] is True
    stored = get_job(db_session, job_id)
    assert stored.status == "expired"
    assert stored.payload_json is None

    late = _post_result(client, job_id, _extraction())
    assert late.status_code == 409
    assert db_session.query(TransactionDraft).count() == 0


def test_claim_lease_capped_by_deadline_plus_10(db_session, sample_user, monkeypatch):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 30)
    job = _enqueue(db_session, sample_user, "lease-cap")
    claimed = claim_next_job(db_session, lease_seconds=3600)
    deadline = claimed.deadline_at
    lease = claimed.lease_expires_at
    if deadline.tzinfo is None:
        deadline = deadline.replace(tzinfo=timezone.utc)
    if lease.tzinfo is None:
        lease = lease.replace(tzinfo=timezone.utc)
    assert lease == deadline + timedelta(seconds=10)
    assert claimed.id == job.id


# --- 4/7: malformed raw result ---------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        {"status": "done", "raw": "bukan json"},
        {"status": "done", "raw": "[1, 2, 3]"},
        {"status": "done", "raw": ""},
        {"status": "done", "raw": "   "},
        {"status": "done", "raw": 123},
        {"status": "done", "raw": {"final_response": "halo"}},
        {"status": "done"},
        {"status": "done", "reply": "Halo."},
        {
            "status": "done",
            "reply": "Draf dibuat.",
            "extraction": {"action": "expense", "amount": "20000"},
        },
        {"status": "done", "raw": '{"action": "shared_error"}'},
        {"status": "done", "raw": '{"action": "byok_error"}'},
        {"status": "failed", "reason": {"x": 1}},
        {"status": "failed", "reason": "x" * 201},
        {"status": "unknown", "raw": "{}"},
    ],
)
def test_malformed_result_422_job_failed_payload_cleared(
    bridge_on, db_session, funded, body
):
    user, _ = funded
    job = _claimed(db_session, user, f"malformed-{uuid.uuid4().hex}")
    client = TestClient(app, raise_server_exceptions=False)
    res = _post_result(client, job.id, body)
    assert res.status_code == 422, res.text
    stored = get_job(db_session, job.id)
    assert stored.status == "failed"
    assert stored.payload_json is None
    assert db_session.query(TransactionDraft).count() == 0


@pytest.mark.parametrize(
    "amount,expected",
    [
        ("20.000", Decimal("20000")),
        ("1.500.000", Decimal("1500000")),
        ("20.000,50", Decimal("20000.50")),
        ("20000,50", Decimal("20000.50")),
        ("Rp 20.000", Decimal("20000")),
        (20000, Decimal("20000")),
        (20000.5, Decimal("20000.5")),
    ],
)
def test_indonesian_amount_formats_at_draft_gate(db_session, funded, amount, expected):
    """Extraction amounts are parsed by the draft gate, for every model."""
    from rezekify.services.transaction_drafts import create_draft

    user, _ = funded
    draft = create_draft(
        db_session,
        user_id=user.id,
        action="expense",
        amount=amount,
        account_name="Tunai",
        category_name="Makanan & Minuman",
        description="kopi",
    )
    assert Decimal(str(draft.amount)) == expected


@pytest.mark.parametrize(
    "amount",
    ["NaN", "Infinity", float("nan"), float("inf"), "99999999999999", 0, -5000, True, None, "abc"],
)
def test_malformed_amounts_rejected_at_draft_gate(db_session, funded, amount):
    from rezekify.services.transaction_drafts import (
        DraftValidationError,
        create_draft,
    )

    user, _ = funded
    with pytest.raises(DraftValidationError):
        create_draft(
            db_session,
            user_id=user.id,
            action="expense",
            amount=amount,
            account_name="Tunai",
            category_name="Makanan & Minuman",
            description="kopi",
        )
    db_session.rollback()
    assert db_session.query(TransactionDraft).count() == 0


def test_final_response_sanitized_in_response(
    bridge_on, db_session, db_engine, funded, monkeypatch
):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 10)
    user, _ = funded
    db_session.add(
        UserSettings(
            user_id=user.id,
            ai_provider=AIProvider.SYSTEM,
            ai_model="muse",
            is_custom_ai_enabled=False,
        )
    )
    db_session.commit()

    stop = threading.Event()

    def listener():
        session = sessionmaker(bind=db_engine)()
        try:
            deadline = time.time() + 8
            job = None
            while time.time() < deadline and not stop.is_set():
                job = claim_next_job(session, lease_seconds=120)
                if job is not None:
                    break
                stop.wait(0.05)
            if job is None:
                return
            client = TestClient(app)
            _post_result(
                client,
                job.id,
                {
                    "status": "done",
                    "raw": json.dumps(
                        {
                            "thought": "selesai",
                            "final_response": "Selesai. api_key=sk-abcdefghij123456",
                        }
                    ),
                },
            )
        finally:
            session.close()

    thread = threading.Thread(target=listener, daemon=True)
    thread.start()
    try:
        client = TestClient(app)
        res = client.post(
            "/api/v1/dashboard/ai-chat",
            json={"message": "beli kopi"},
            headers={"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"},
        )
    finally:
        stop.set()
        thread.join(timeout=10)
    assert res.status_code == 200, res.text
    assert "sk-abcdefghij" not in res.json()["reply"]


# --- 5: media + payload/result lifetime ------------------------------------


def _media_job(db_session, user, key):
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
        idempotency_key=key,
    )
    return job, media


def _media_url(job_id, exp):
    sig = hmac.new(
        SECRET.encode(), f"media.{job_id}.{exp}".encode(), hashlib.sha256
    ).hexdigest()
    return f"/api/v1/bridge/jobs/{job_id}/media?exp={exp}&sig={sig}"


def test_media_requires_claimed_live_lease_and_no_store(
    bridge_on, db_session, funded
):
    user, _ = funded
    job, media = _media_job(db_session, user, "media-claimed")
    client = TestClient(app)
    exp = int(time.time()) + 180
    # Queued (not claimed): signed URL alone is not enough.
    assert client.get(_media_url(job.id, exp)).status_code == 404

    claim_next_job(db_session, lease_seconds=120)
    ok = client.get(_media_url(job.id, exp))
    assert ok.status_code == 200
    assert ok.content == media
    assert "no-store" in ok.headers.get("cache-control", "")

    # Lease expired -> media gone. Room affinity: the job is requeued
    # affinity-free while its deadline lives (another room may take
    # the hop and fetch the media under its own claim), so the
    # payload survives but the signed URL alone still gets 404.
    past = datetime.now(timezone.utc) - timedelta(seconds=10)
    db_session.query(AiJob).filter(AiJob.id == job.id).update(
        {"lease_expires_at": past}, synchronize_session=False
    )
    db_session.commit()
    db_session.expire_all()
    assert client.get(_media_url(job.id, exp)).status_code == 404
    assert get_job(db_session, job.id).status == "queued"
    assert get_job(db_session, job.id).claimed_by_room is None
    assert get_job(db_session, job.id).payload_json is not None


def test_media_url_ttl_180(bridge_on, db_session, funded):
    user, _ = funded
    job, _media = _media_job(db_session, user, "media-ttl")
    client = TestClient(app)
    before = int(time.time())
    res = client.get(
        "/api/v1/bridge/next?wait=0",
        headers=_headers("GET", "/api/v1/bridge/next?wait=0"),
    )
    after = int(time.time())
    url = res.json()["job"]["media_url"]
    exp = int(url.split("exp=")[1].split("&")[0])
    assert before + 180 <= exp <= after + 180


def test_sweep_clears_old_result_json(db_session, sample_user):
    job = _enqueue(db_session, sample_user, "sweep-result")
    claim_next_job(db_session, lease_seconds=120)
    from rezekify.services.bridge_jobs import complete_job

    complete_job(db_session, job.id, {"status": "done", "reply": "ok"})
    old = datetime.now(timezone.utc) - timedelta(hours=2)
    db_session.query(AiJob).filter(AiJob.id == job.id).update(
        {"updated_at": old}, synchronize_session=False
    )
    db_session.commit()
    db_session.expire_all()
    expire_stale_jobs(db_session)
    assert get_job(db_session, job.id).result_json is None


def test_visitor_clears_result_json_after_read(
    bridge_on, db_session, db_engine, funded, monkeypatch
):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 10)
    user, _ = funded
    db_session.add(
        UserSettings(
            user_id=user.id,
            ai_provider=AIProvider.SYSTEM,
            ai_model="muse",
            is_custom_ai_enabled=False,
        )
    )
    db_session.commit()

    stop = threading.Event()

    def listener():
        session = sessionmaker(bind=db_engine)()
        try:
            deadline = time.time() + 8
            job = None
            while time.time() < deadline and not stop.is_set():
                job = claim_next_job(session, lease_seconds=120)
                if job is not None:
                    break
                stop.wait(0.05)
            if job is not None:
                client = TestClient(app)
                _post_result(
                    client,
                    job.id,
                    {"status": "done", "raw": '{"final_response": "Halo."}'},
                )
        finally:
            session.close()

    thread = threading.Thread(target=listener, daemon=True)
    thread.start()
    try:
        client = TestClient(app)
        res = client.post(
            "/api/v1/dashboard/ai-chat",
            json={"message": "halo"},
            headers={"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"},
        )
    finally:
        stop.set()
        thread.join(timeout=10)
    assert res.status_code == 200, res.text
    assert res.json()["reply"] == "Halo."
    stored = db_session.query(AiJob).one()
    db_session.expire_all()
    assert stored.result_json is None
    assert stored.payload_json is None


# --- 6: Telegram ------------------------------------------------------------


def _telegram_muse_user(db_session, sample_user, monkeypatch, exhibition=True):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", exhibition)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", SECRET)
    sample_user.telegram_chat_id = 424242
    db_session.add(
        UserSettings(
            user_id=sample_user.id,
            ai_provider=AIProvider.SYSTEM,
            ai_model="muse",
            is_custom_ai_enabled=False,
        )
    )
    db_session.commit()
    return sample_user


def test_telegram_model_list_shows_muse_active_when_exhibition_on(
    db_session, sample_user, monkeypatch
):
    # New ruling (13 Dec): Muse is listed/selectable on Telegram
    # during exhibition mode, marked active when selected; Auto must
    # not be marked active in its place.
    user = _telegram_muse_user(db_session, sample_user, monkeypatch)
    gateway = TelegramGateway(db_session)
    reply = gateway.process_text_message(chat_id=user.telegram_chat_id, text="/model")
    assert "Muse (Agen Pameran) ✅" in reply
    assert "Auto (Rotasi Otomatis) ✅" not in reply


def test_telegram_message_processed_when_muse_active_reserves_quota(
    db_session, sample_user, monkeypatch
):
    # New ruling (13 Dec): Telegram AI messages from a Muse-selected
    # user run through the same async orchestrator seam as web and
    # reserve one shared-quota unit like any shared model.
    from unittest.mock import AsyncMock

    from rezekify.db.models import UserDailyAIUsage

    user = _telegram_muse_user(db_session, sample_user, monkeypatch)
    gateway = TelegramGateway(db_session)
    gateway.orchestrator.handle_message_async = AsyncMock(
        return_value={"reply": "Halo dari Muse.", "draft": None, "transaction": None}
    )
    reply = gateway.process_text_message(
        chat_id=user.telegram_chat_id, text="beli kopi 20rb"
    )
    assert "Halo dari Muse" in reply
    gateway.orchestrator.handle_message_async.assert_awaited_once()
    db_session.expire_all()
    usage = db_session.query(UserDailyAIUsage).all()
    assert sum(int(u.request_count or 0) for u in usage) == 1


def test_telegram_switch_to_auto_from_muse(db_session, sample_user, monkeypatch):
    user = _telegram_muse_user(db_session, sample_user, monkeypatch)
    gateway = TelegramGateway(db_session)
    reply = gateway.process_text_message(
        chat_id=user.telegram_chat_id, text="/model 0"
    )
    assert "Auto" in reply
    rec = db_session.query(UserSettings).filter_by(user_id=user.id).one()
    db_session.expire_all()
    assert rec.ai_model == "auto"


# --- 8: burst limit on Muse path -------------------------------------------


def test_muse_path_burst_limit_429_when_queue_full_spam(
    bridge_on, db_session, funded, monkeypatch
):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 5)
    user, _ = funded
    db_session.add(
        UserSettings(
            user_id=user.id,
            ai_provider=AIProvider.SYSTEM,
            ai_model="muse",
            is_custom_ai_enabled=False,
        )
    )
    # Fill the queue with other users' jobs so visitor falls back fast.
    for i in range(5):
        other = User(
            email=f"burst_filler_{i}@rezekify.local",
            password_hash="h",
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
            idempotency_key=f"burst-filler-{i}",
        )
    db_session.commit()
    client = TestClient(app, raise_server_exceptions=False)
    auth = {"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"}
    statuses = []
    for _ in range(15):
        res = client.post(
            "/api/v1/dashboard/ai-chat",
            json={"message": "beli kopi 20rb pakai Tunai"},
            headers=auth,
        )
        statuses.append(res.status_code)
        if res.status_code == 429:
            break
    assert 429 in statuses
    # Burst chat default is 10/min: first 10 pass (fallback), then 429.
    assert statuses[:10] == [200] * 10
    assert statuses[10] == 429


# --- 9: secret gating + effective model -------------------------------------


def test_exhibition_without_secret_muse_hidden_unswitchable_inactive(
    db_session, sample_user, monkeypatch
):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", True)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", "")
    models = [o.model for o in build_shared_model_options(db_session)]
    assert "muse" not in models
    with pytest.raises(HTTPException) as exc:
        switch_user_active_model(db_session, sample_user.id, AIProvider.SYSTEM, "muse")
    assert exc.value.status_code == 400
    rec = db_session.query(UserSettings).filter_by(user_id=sample_user.id).one()
    rec.ai_model = "muse"
    db_session.commit()
    assert is_muse_model_active(db_session, sample_user.id) is False
    resp = _build_ai_settings_response(rec, db=db_session, user=sample_user)
    assert resp.model == "auto"
    assert "muse" not in [o.model for o in resp.available_models]


def test_mode_off_stored_muse_reports_effective_auto(
    db_session, sample_user, monkeypatch
):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", False)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", SECRET)
    db_session.add(
        UserSettings(
            user_id=sample_user.id,
            ai_provider=AIProvider.SYSTEM,
            ai_model="muse",
            is_custom_ai_enabled=False,
        )
    )
    db_session.commit()
    assert is_muse_model_active(db_session, sample_user.id) is False
    rec = db_session.query(UserSettings).filter_by(user_id=sample_user.id).one()
    resp = _build_ai_settings_response(rec, db=db_session, user=sample_user)
    assert resp.model == "auto"
    assert "muse" not in [o.model for o in resp.available_models]
    assert "Muse" not in json.dumps(resp.model_dump(mode="json"))


# --- config validation -------------------------------------------------------


def test_config_defaults_env_independent(monkeypatch):
    for name in (
        "EXHIBITION_MODE",
        "BRIDGE_HMAC_SECRET",
        "BRIDGE_WAIT_SECONDS",
        "BRIDGE_LEASE_SECONDS",
        "BRIDGE_QUEUE_MAX",
    ):
        monkeypatch.delenv(name, raising=False)
    cfg = Settings(_env_file=None)
    assert cfg.EXHIBITION_MODE is False
    assert cfg.BRIDGE_HMAC_SECRET == ""
    assert cfg.BRIDGE_WAIT_SECONDS == 85
    assert cfg.BRIDGE_LEASE_SECONDS == 120
    assert cfg.BRIDGE_QUEUE_MAX == 5


@pytest.mark.parametrize(
    "kwargs",
    [
        {"BRIDGE_QUEUE_MAX": 0},
        {"BRIDGE_LEASE_SECONDS": 9},
        {"BRIDGE_WAIT_SECONDS": 4},
        {"BRIDGE_WAIT_SECONDS": 301},
        {"EXHIBITION_MODE": True, "BRIDGE_HMAC_SECRET": "short"},
        {"EXHIBITION_MODE": True, "BRIDGE_HMAC_SECRET": ""},
    ],
)
def test_config_bounds_validated(monkeypatch, kwargs):
    for name in (
        "EXHIBITION_MODE",
        "BRIDGE_HMAC_SECRET",
        "BRIDGE_WAIT_SECONDS",
        "BRIDGE_LEASE_SECONDS",
        "BRIDGE_QUEUE_MAX",
    ):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **kwargs)
