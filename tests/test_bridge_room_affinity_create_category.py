"""Room affinity for Muse bridge chains + create_category tool.

Affinity: a room that claimed hop 1 of a visitor request is bound to
that chain; it may only claim the chain's next hop, never another
user's job, until the chain ends (final/timeout/failed/lease expiry).
Create category: the copilot can create a missing category
deterministically (idempotent, user-scoped) instead of telling the
user to create it manually; receipt/voice extraction creates a
missing category before the PENDING draft. Accounts follow the same pattern since the create_account follow-up.
"""

import io
import json
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from rezekify.agent.orchestrator import AgentOrchestrator
from rezekify.agent.runtime import build_cognitive_system_prompt
from rezekify.agent.tools import AGENT_TOOL_DEFINITIONS, AgentToolDispatcher
from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.core.bridge_auth import sign_bridge_request
from rezekify.core.config import settings
from rezekify.core.security import create_access_token
from rezekify.db.models import (
    Account,
    AccountType,
    AIProvider,
    AiJob,
    Base,
    BridgeRoomBinding,
    Category,
    CategoryType,
    DraftStatus,
    TransactionDraft,
    User,
    UserSettings,
)
from rezekify.services.bridge_jobs import (
    claim_next_job,
    complete_job,
    enqueue_job,
    expire_job_on_timeout,
    fail_job,
    get_job,
    release_room_binding,
)

SECRET = "test-bridge-secret-0123456789abcdef"


@pytest.fixture(scope="function")
def db_engine(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path}/bridge_affinity.db",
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


def _make_user(db_session, n):
    user = User(
        email=f"affinity_user_{n}@rezekify.local",
        password_hash="test_hash",
        full_name=f"Affinity User {n}",
        monthly_cycle_day=1,
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


def _enqueue(db_session, user, key, chain_id=None, affinity_room=None):
    return enqueue_job(
        db_session,
        user_id=user.id,
        kind="chat",
        payload={"system_prompt": "s", "text": f"job {key}"},
        idempotency_key=key,
        chain_id=chain_id,
        affinity_room=affinity_room,
    )


def _binding(db_session, room):
    db_session.expire_all()
    return (
        db_session.query(BridgeRoomBinding)
        .filter(BridgeRoomBinding.room == room)
        .first()
    )


# --- affinity: bound room refuses other users, hop returns to same room ---


def test_bound_room_refuses_other_user_job_and_gets_own_hop(db_session):
    user_a = _make_user(db_session, 1)
    user_b = _make_user(db_session, 2)
    chain = uuid.uuid4().hex
    hop1 = _enqueue(db_session, user_a, "aff-hop1", chain_id=chain)
    other = _enqueue(db_session, user_b, "aff-other")

    claimed = claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA")
    assert claimed.id == hop1.id
    assert claimed.claimed_by_room == "Pameran-AAAA"
    complete_job(db_session, hop1.id, {"status": "done", "raw": "{}"})

    # Gap between hops: room is still bound, must not take user B's job.
    assert claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA") is None
    # A free room takes the new job.
    free_claim = claim_next_job(db_session, lease_seconds=120, room="Pameran-BBBB")
    assert free_claim.id == other.id

    # Hop 2 (tool observation) is marked with hop 1's room and returns there.
    hop2 = _enqueue(
        db_session, user_a, "aff-hop2", chain_id=chain, affinity_room="Pameran-AAAA"
    )
    assert hop2.affinity_room == "Pameran-AAAA"
    # Another free room must not steal the bound hop.
    assert claim_next_job(db_session, lease_seconds=120, room="Pameran-CCCC") is None
    claimed_hop2 = claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA")
    assert claimed_hop2.id == hop2.id
    assert claimed_hop2.claimed_by_room == "Pameran-AAAA"


def test_free_room_takes_new_job(db_session):
    user = _make_user(db_session, 3)
    job = _enqueue(db_session, user, "aff-free")
    claimed = claim_next_job(db_session, lease_seconds=120, room="Pameran-FREE")
    assert claimed.id == job.id
    assert _binding(db_session, "Pameran-FREE") is not None


def test_binding_released_on_final_release_and_room_reusable(db_session):
    user_a = _make_user(db_session, 4)
    user_b = _make_user(db_session, 5)
    chain = uuid.uuid4().hex
    job = _enqueue(db_session, user_a, "aff-final", chain_id=chain)
    claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA")
    complete_job(db_session, job.id, {"status": "done", "raw": "{}"})
    assert _binding(db_session, "Pameran-AAAA") is not None

    # Orchestrator releases after final_response.
    assert release_room_binding(db_session, "Pameran-AAAA", chain) is True
    assert _binding(db_session, "Pameran-AAAA") is None

    other = _enqueue(db_session, user_b, "aff-after-final")
    claimed = claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA")
    assert claimed.id == other.id


def test_binding_released_on_timeout_and_failed(db_session):
    user_a = _make_user(db_session, 6)
    user_b = _make_user(db_session, 7)

    job = _enqueue(db_session, user_a, "aff-timeout", chain_id=uuid.uuid4().hex)
    claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA")
    assert expire_job_on_timeout(db_session, job.id) is True
    assert _binding(db_session, "Pameran-AAAA") is None

    job_b = _enqueue(db_session, user_b, "aff-failed", chain_id=uuid.uuid4().hex)
    claimed = claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA")
    assert claimed.id == job_b.id
    fail_job(db_session, job_b.id, "boom")
    assert _binding(db_session, "Pameran-AAAA") is None


def test_lease_expired_hop_requeued_and_taken_by_other_room(db_session):
    user = _make_user(db_session, 8)
    chain = uuid.uuid4().hex
    job = _enqueue(db_session, user, "aff-lease", chain_id=chain)
    claimed = claim_next_job(db_session, lease_seconds=120, room="Pameran-DEAD")
    assert claimed.id == job.id

    # Room dies mid-chain: lease lapses while the visitor deadline lives.
    past = datetime.now(timezone.utc) - timedelta(seconds=5)
    db_session.query(AiJob).filter(AiJob.id == job.id).update(
        {"lease_expires_at": past}, synchronize_session=False
    )
    db_session.commit()
    db_session.expire_all()

    taken = claim_next_job(db_session, lease_seconds=120, room="Pameran-LIVE")
    assert taken is not None and taken.id == job.id
    assert taken.claimed_by_room == "Pameran-LIVE"
    assert _binding(db_session, "Pameran-DEAD") is None
    binding = _binding(db_session, "Pameran-LIVE")
    assert binding is not None and binding.chain_id == chain
    # The dead room's late result loses: job is claimed by the live room
    # with a fresh lease, so completing is the live room's transition;
    # the stored claimed_by_room proves ownership moved.
    assert get_job(db_session, job.id).claimed_by_room == "Pameran-LIVE"


def test_affinity_expired_queued_hop_taken_by_other_room(db_session):
    user = _make_user(db_session, 9)
    chain = uuid.uuid4().hex
    hop1 = _enqueue(db_session, user, "aff-exp-hop1", chain_id=chain)
    claim_next_job(db_session, lease_seconds=120, room="Pameran-GONE")
    complete_job(db_session, hop1.id, {"status": "done", "raw": "{}"})
    hop2 = _enqueue(
        db_session, user, "aff-exp-hop2", chain_id=chain, affinity_room="Pameran-GONE"
    )
    # Bound room never re-listens: affinity window lapses.
    past = datetime.now(timezone.utc) - timedelta(seconds=5)
    db_session.query(AiJob).filter(AiJob.id == hop2.id).update(
        {"affinity_expires_at": past}, synchronize_session=False
    )
    db_session.query(BridgeRoomBinding).filter(
        BridgeRoomBinding.room == "Pameran-GONE"
    ).update({"expires_at": past}, synchronize_session=False)
    db_session.commit()
    db_session.expire_all()

    taken = claim_next_job(db_session, lease_seconds=120, room="Pameran-NEW1")
    assert taken is not None and taken.id == hop2.id
    assert taken.claimed_by_room == "Pameran-NEW1"


def test_anonymous_legacy_one_slot_and_cannot_steal_named_hop(db_session):
    user_a = _make_user(db_session, 10)
    user_b = _make_user(db_session, 11)
    chain = uuid.uuid4().hex
    hop1 = _enqueue(db_session, user_a, "aff-anon-hop1", chain_id=chain)
    claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA")
    complete_job(db_session, hop1.id, {"status": "done", "raw": "{}"})
    hop2 = _enqueue(
        db_session, user_a, "aff-anon-hop2", chain_id=chain, affinity_room="Pameran-AAAA"
    )
    other = _enqueue(db_session, user_b, "aff-anon-other")

    # Legacy listener without a room code: takes the unbound job, not
    # the hop bound to a named room.
    anon_claim = claim_next_job(db_session, lease_seconds=120)
    assert anon_claim.id == other.id
    assert anon_claim.claimed_by_room == ""
    named_claim = claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA")
    assert named_claim.id == hop2.id


def test_five_rooms_parallel_distinct_jobs_then_bound_refusal(db_session, db_engine):
    users = [_make_user(db_session, 20 + i) for i in range(5)]
    jobs = [_enqueue(db_session, user, f"aff-par-{i}") for i, user in enumerate(users)]
    rooms = [f"Pameran-{i:04X}" for i in range(5)]
    results = {}
    errors = {}

    def claim(room):
        session = sessionmaker(bind=db_engine)()
        try:
            job = claim_next_job(session, lease_seconds=120, room=room)
            results[room] = job.id if job else None
        except Exception as exc:  # pragma: no cover - failure detail
            errors[room] = exc
        finally:
            session.close()

    threads = [threading.Thread(target=claim, args=(room,)) for room in rooms]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=10)
    assert not errors
    assert sorted(str(v) for v in results.values()) == sorted(str(j.id) for j in jobs)
    assert len(set(results.values())) == 5

    # Finish one chain's job but keep its room bound; a new user's job
    # must not go to that bound room, only to a free room.
    bound_room = rooms[0]
    bound_job_id = results[bound_room]
    complete_job(db_session, bound_job_id, {"status": "done", "raw": "{}"})
    user_f = _make_user(db_session, 29)
    new_job = _enqueue(db_session, user_f, "aff-par-new")
    assert claim_next_job(db_session, lease_seconds=120, room=bound_room) is None
    free_claim = claim_next_job(db_session, lease_seconds=120, room="Pameran-FREE")
    assert free_claim.id == new_job.id


def _bridge_headers(method, path, body=b""):
    ts = int(time.time())
    nonce = uuid.uuid4().hex
    return {
        "X-Bridge-Timestamp": str(ts),
        "X-Bridge-Nonce": nonce,
        "X-Bridge-Signature": sign_bridge_request(SECRET, method, path, body, ts, nonce),
    }


def test_http_bound_room_poll_empty_free_room_gets_job(bridge_on, db_session):
    user_a = _make_user(db_session, 30)
    user_b = _make_user(db_session, 31)
    chain = uuid.uuid4().hex
    hop1 = _enqueue(db_session, user_a, "aff-http-hop1", chain_id=chain)
    claim_next_job(db_session, lease_seconds=120, room="Pameran-AAAA")
    complete_job(db_session, hop1.id, {"status": "done", "raw": "{}"})
    other = _enqueue(db_session, user_b, "aff-http-other")

    client = TestClient(app)
    path = "/api/v1/bridge/next?wait=0&room=Pameran-AAAA"
    res = client.get(path, headers=_bridge_headers("GET", path))
    assert res.status_code == 200, res.text
    assert res.json() == {"job": None}

    path = "/api/v1/bridge/next?wait=0&room=Pameran-BBBB"
    res = client.get(path, headers=_bridge_headers("GET", path))
    assert res.status_code == 200, res.text
    assert res.json()["job"]["job_id"] == str(other.id)


def test_migration_015_upgrade_downgrade_reupgrade(tmp_path):
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, inspect

    db_url = f"sqlite:///{(tmp_path / 'affinity_migration.db').as_posix()}"
    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", db_url)

    command.upgrade(cfg, "head")
    engine = create_engine(db_url)
    try:
        inspector = inspect(engine)
        assert "bridge_room_bindings" in inspector.get_table_names()
        columns = {c["name"] for c in inspector.get_columns("ai_jobs")}
        assert {"chain_id", "affinity_room", "affinity_expires_at", "claimed_by_room"} <= columns
    finally:
        engine.dispose()

    command.downgrade(cfg, "014")
    engine = create_engine(db_url)
    try:
        inspector = inspect(engine)
        assert "bridge_room_bindings" not in inspector.get_table_names()
        columns = {c["name"] for c in inspector.get_columns("ai_jobs")}
        assert "affinity_room" not in columns
    finally:
        engine.dispose()

    command.upgrade(cfg, "head")
    engine = create_engine(db_url)
    try:
        assert "bridge_room_bindings" in inspect(engine).get_table_names()
    finally:
        engine.dispose()


# --- create_category tool ---


@pytest.fixture
def bca_user(db_session, sample_user):
    account = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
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
    db_session.refresh(account)
    return sample_user, account


def test_create_category_tool_registered_and_prompt_teaches_it():
    names = [t["name"] for t in AGENT_TOOL_DEFINITIONS]
    assert "create_category" in names
    prompt = build_cognitive_system_prompt(
        user_context={
            "operational_free_cash": 1000000,
            "daily_safe_runway": 50000,
            "days_remaining": 20,
            "health_status": "AMAN",
            "upcoming_bills": [],
            "categories": {"EXPENSE": ["Makanan & Minuman"], "INCOME": ["Gaji"]},
        }
    )
    assert "create_category" in prompt
    assert "Makanan & Minuman" in prompt
    assert "jangan" in prompt.lower() and "manual" in prompt.lower()


def test_create_category_new_then_duplicate_idempotent_case_insensitive(
    db_session, bca_user
):
    user, _ = bca_user
    dispatcher = AgentToolDispatcher(db_session)
    first = dispatcher.dispatch(
        user.id, "create_category", {"name": "  Pulsa  ", "category_type": "EXPENSE"}
    )
    assert first["status"] == "success", first
    assert first["created"] is True
    assert first["category"]["name"] == "Pulsa"
    assert first["category"]["category_type"] == "EXPENSE"

    again = dispatcher.dispatch(
        user.id, "create_category", {"name": "pulsa", "category_type": "expense"}
    )
    assert again["status"] == "success", again
    assert again["created"] is False
    assert again["category"]["id"] == first["category"]["id"]
    count = (
        db_session.query(Category)
        .filter(Category.user_id == user.id, Category.name.ilike("pulsa"))
        .count()
    )
    assert count == 1


def test_create_category_wrong_type_and_invalid_names_rejected(db_session, bca_user):
    user, _ = bca_user
    dispatcher = AgentToolDispatcher(db_session)
    for args in (
        {"name": "Pulsa", "category_type": "TRANSFER"},
        {"name": "", "category_type": "EXPENSE"},
        {"name": "   ", "category_type": "EXPENSE"},
        {"name": "x" * 51, "category_type": "EXPENSE"},
        {"name": "Pulsa%", "category_type": "EXPENSE"},
        {"name": "Pulsa_2026", "category_type": "EXPENSE"},
        {"name": "Pulsa\njahat", "category_type": "EXPENSE"},
        {"name": 12345, "category_type": "EXPENSE"},
    ):
        result = dispatcher.dispatch(user.id, "create_category", args)
        assert result["status"] == "error", (args, result)
    assert (
        db_session.query(Category)
        .filter(Category.user_id == user.id, Category.name.ilike("%pulsa%"))
        .count()
        == 0
    )


def test_create_category_scoped_to_request_user(db_session, bca_user):
    user, _ = bca_user
    other = _make_user(db_session, 40)
    db_session.add(
        Category(user_id=other.id, name="Pulsa", category_type=CategoryType.EXPENSE)
    )
    db_session.commit()

    dispatcher = AgentToolDispatcher(db_session)
    result = dispatcher.dispatch(
        user.id, "create_category", {"name": "Pulsa", "category_type": "EXPENSE"}
    )
    assert result["status"] == "success", result
    assert result["created"] is True
    mine = (
        db_session.query(Category)
        .filter(Category.user_id == user.id, Category.name == "Pulsa")
        .one()
    )
    assert str(mine.id) == result["category"]["id"]
    # Other user's category untouched, still exactly one.
    assert (
        db_session.query(Category)
        .filter(Category.user_id == other.id, Category.name == "Pulsa")
        .count()
        == 1
    )


def test_create_category_income_type(db_session, bca_user):
    user, _ = bca_user
    dispatcher = AgentToolDispatcher(db_session)
    result = dispatcher.dispatch(
        user.id, "create_category", {"name": "Bonus", "category_type": "INCOME"}
    )
    assert result["status"] == "success", result
    assert result["category"]["category_type"] == "INCOME"


# --- pulsa flow end to end through the Muse bridge ---


class RoomListener:
    """Claims jobs as one named room and answers scripted raw protocol."""

    def __init__(self, db_engine, room, script):
        self.db_engine = db_engine
        self.room = room
        self.script = list(script)
        self.payloads = []
        self.claimed_rooms = []
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        self.thread.start()
        return self

    def _run(self):
        session = sessionmaker(bind=self.db_engine)()
        try:
            while not self.stop.is_set() and len(self.payloads) < len(self.script):
                job = claim_next_job(session, lease_seconds=120, room=self.room)
                if job is None:
                    self.stop.wait(0.05)
                    continue
                idx = len(self.payloads)
                self.claimed_rooms.append(job.claimed_by_room)
                self.payloads.append(json.loads(job.payload_json or "{}"))
                raw = self.script[idx]
                if isinstance(raw, dict):
                    raw = json.dumps(raw)
                complete_job(session, job.id, {"status": "done", "raw": raw})
        finally:
            session.close()

    def join(self):
        self.stop.set()
        self.thread.join(timeout=10)
        assert not self.thread.is_alive()


def _tool(name, arguments):
    return {"thought": "perlu tool", "tool_call": {"name": name, "arguments": arguments}}


def test_pulsa_flow_category_created_then_pending_draft_same_room(
    bridge_on, db_session, db_engine, bca_user
):
    user, account = bca_user
    assert (
        db_session.query(Category)
        .filter(Category.user_id == user.id, Category.name.ilike("pulsa"))
        .count()
        == 0
    )
    listener = RoomListener(
        db_engine,
        "Pameran-PULSA",
        [
            _tool("create_category", {"name": "Pulsa", "category_type": "EXPENSE"}),
            _tool(
                "record_transaction",
                {
                    "action": "expense",
                    "amount": 25500,
                    "account_name": "BCA",
                    "category_name": "Pulsa",
                    "description": "pulsa",
                },
            ),
            {
                "thought": "selesai",
                "final_response": "Kategori Pulsa dibuat, draf Rp25.500 menunggu konfirmasi.",
            },
        ],
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-chat",
        json={"message": "beli pulsa 25.500 pakai BCA kategori Pulsa"},
        headers={"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"},
    )
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["bridge_fallback"] is False
    assert data["draft"]["status"] == "PENDING"
    assert data["draft"]["amount"] == 25500
    assert data["draft"]["account_name"] == "BCA"
    assert data["draft"]["category_name"] == "Pulsa"
    # All three hops stayed in the room that claimed hop 1.
    assert listener.claimed_rooms == ["Pameran-PULSA"] * 3
    assert "OBSERVASI DARI create_category" in listener.payloads[1]["text"]
    assert "OBSERVASI DARI record_transaction" in listener.payloads[2]["text"]
    # Category list in the prompt lets the model see Pulsa was missing.
    assert "Makanan & Minuman" in listener.payloads[0]["system_prompt"]

    db_session.expire_all()
    category = (
        db_session.query(Category)
        .filter(Category.user_id == user.id, Category.name == "Pulsa")
        .one()
    )
    assert category.category_type == CategoryType.EXPENSE
    draft = db_session.query(TransactionDraft).one()
    assert draft.status == DraftStatus.PENDING
    assert draft.category_id == category.id
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")
    # Binding released after final: the room may take a new job.
    assert _binding(db_session, "Pameran-PULSA") is None


def test_receipt_extraction_new_category_created_before_draft(
    bridge_on, db_session, db_engine, bca_user
):
    user, account = bca_user
    buf = io.BytesIO()
    Image.new("RGB", (2, 2), (255, 255, 255)).save(buf, format="JPEG")
    listener = RoomListener(
        db_engine,
        "Pameran-STRUK",
        [
            {
                "action": "expense",
                "amount": 25500,
                "account_name": "BCA",
                "category_name": "Pulsa",
                "note": "pulsa",
            }
        ],
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-receipt",
        files={"file": ("receipt.jpg", io.BytesIO(buf.getvalue()), "image/jpeg")},
        data={"message": "catat struk ini"},
        headers={"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"},
    )
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["draft"]["status"] == "PENDING"
    assert data["draft"]["category_name"] == "Pulsa"
    db_session.expire_all()
    assert (
        db_session.query(Category)
        .filter(Category.user_id == user.id, Category.name == "Pulsa")
        .count()
        == 1
    )
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")
    assert _binding(db_session, "Pameran-STRUK") is None


def test_voice_extraction_new_category_created_before_draft(
    bridge_on, db_session, db_engine, bca_user
):
    user, account = bca_user
    listener = RoomListener(
        db_engine,
        "Pameran-SUARA",
        [
            {
                "transcription": "beli pulsa dua puluh lima ribu lima ratus pakai BCA",
                "action": "expense",
                "amount": 25500,
                "account_name": "BCA",
                "category_name": "Pulsa",
                "note": "pulsa",
            }
        ],
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-voice",
        files={
            "file": (
                "voice.webm",
                io.BytesIO(b"\x1a\x45\xdf\xa3fake-webm-audio-bytes"),
                "audio/webm",
            )
        },
        data={"message": ""},
        headers={"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"},
    )
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["draft"]["status"] == "PENDING"
    assert data["draft"]["category_name"] == "Pulsa"
    db_session.expire_all()
    assert (
        db_session.query(Category)
        .filter(Category.user_id == user.id, Category.name == "Pulsa")
        .count()
        == 1
    )
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")


def test_extraction_missing_account_created_before_draft(db_session, bca_user):
    # Grant 13 Dec 2026 follow-up: extraction creates the named
    # funding account (zero balance) and category before the draft.
    user, _ = bca_user
    orchestrator = AgentOrchestrator(db_session)
    res = orchestrator._execute_action(
        user.id,
        {
            "action": "expense",
            "amount": 25500,
            "account_name": "Bank Gaib",
            "category_name": "Pulsa",
            "note": "pulsa",
        },
        "beli pulsa",
    )
    assert res["draft"] is not None
    assert res["draft"]["status"] == "PENDING"
    assert res["draft"]["account_name"] == "Bank Gaib"
    db_session.expire_all()
    account = db_session.query(Account).filter(Account.name == "Bank Gaib").one()
    assert account.current_balance == Decimal("0.00")
    assert (
        db_session.query(Category)
        .filter(Category.user_id == user.id, Category.name == "Pulsa")
        .count()
        == 1
    )
