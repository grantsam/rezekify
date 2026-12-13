"""Parity: Muse runs behind the same orchestrator as shared models.

The scripted listener below stands in for the Muse rooms: it claims
bridge jobs and answers with the raw model protocol (ReAct
tool_call/final_response JSON for chat, extraction JSON for
receipt/voice). Tool execution, PENDING drafts, telemetry and quota
must all behave exactly like the shared-provider path.
"""

import io
import json
import threading
import time
import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from rezekify.agent.runtime import AUDIO_SYSTEM_PROMPT, SYSTEM_PROMPT, build_cognitive_system_prompt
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
    Category,
    CategoryType,
    DraftStatus,
    PlatformDailyAIUsage,
    TransactionDraft,
    User,
    UserDailyAIUsage,
    UserSettings,
    Vault,
    VaultType,
)
from rezekify.services.bridge_jobs import claim_next_job, complete_job, enqueue_job

SECRET = "test-bridge-secret-0123456789abcdef"


@pytest.fixture(scope="function")
def db_engine(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path}/bridge_parity.db",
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
    db_session.refresh(account)
    return sample_user, account


def _auth(user):
    return {"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"}


def _usage_counts(db_session):
    db_session.expire_all()
    return (
        sum(int(r.request_count or 0) for r in db_session.query(UserDailyAIUsage).all()),
        sum(int(r.request_count or 0) for r in db_session.query(PlatformDailyAIUsage).all()),
    )


class ScriptedListener:
    """Claims jobs in order and answers each with the next scripted raw.

    A script entry is a raw string, a dict (JSON-dumped), or None to
    claim the job and never answer (timeout). ``delays`` optionally
    sleeps before answering the hop at the same index.
    """

    def __init__(self, db_engine, script, delays=None):
        self.db_engine = db_engine
        self.script = list(script)
        self.delays = list(delays or [])
        self.payloads = []
        self.kinds = []
        self.deadlines = []
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        self.thread.start()
        return self

    def _run(self):
        session = sessionmaker(bind=self.db_engine)()
        try:
            while not self.stop.is_set() and len(self.payloads) < len(self.script):
                job = claim_next_job(session, lease_seconds=120)
                if job is None:
                    self.stop.wait(0.05)
                    continue
                idx = len(self.payloads)
                self.kinds.append(job.kind)
                self.deadlines.append(job.deadline_at)
                self.payloads.append(json.loads(job.payload_json or "{}"))
                if idx < len(self.delays) and self.delays[idx]:
                    time.sleep(self.delays[idx])
                raw = self.script[idx]
                if raw is None:
                    continue  # claimed, never answered
                if isinstance(raw, dict):
                    raw = json.dumps(raw)
                complete_job(session, job.id, {"status": "done", "raw": raw})
        finally:
            session.close()

    def join(self):
        self.stop.set()
        self.thread.join(timeout=10)
        assert not self.thread.is_alive()


def _final(text):
    return {"thought": "cukup", "final_response": text}


def _tool(name, arguments=None):
    return {"thought": "perlu tool", "tool_call": {"name": name, "arguments": arguments or {}}}


def test_greeting_one_hop_final_with_copilot_prompt(
    bridge_on, db_session, db_engine, muse_user
):
    user, _ = muse_user
    listener = ScriptedListener(db_engine, [_final("Halo! Mau catat apa hari ini?")]).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-chat", json={"message": "halo"}, headers=_auth(user)
    )
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["reply"] == "Halo! Mau catat apa hari ini?"
    assert data["bridge_fallback"] is False
    assert data["draft"] is None
    assert listener.kinds == ["chat"]
    payload = listener.payloads[0]
    assert "Rezekify Autonomous Cognitive Financial Copilot" in payload["system_prompt"]
    assert "SITUATIONAL AWARENESS" in payload["system_prompt"]
    assert "PENGGUNA: halo" in payload["text"]
    payload_text = json.dumps(payload)
    assert str(user.id) not in payload_text
    assert user.email not in payload_text
    assert "user_id" not in payload
    assert _usage_counts(db_session) == (1, 1)


def test_allowance_question_one_hop_telemetry_softener(
    bridge_on, db_session, db_engine, muse_user
):
    from rezekify.services.bridge_visitor import MUSE_TELEMETRY_SOFTENER

    user, _ = muse_user
    listener = ScriptedListener(
        db_engine, [_final("Jatah aman belanja hari ini sesuai telemetri Anda.")]
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-chat",
        json={"message": "sisa jatah belanja hari ini berapa?"},
        headers=_auth(user),
    )
    listener.join()
    assert res.status_code == 200, res.text
    assert res.json()["bridge_fallback"] is False
    # Exactly one hop: the scripted agent answered from telemetry, no tool job.
    assert listener.kinds == ["chat"]
    assert db_session.query(AiJob).count() == 1
    system_prompt = listener.payloads[0]["system_prompt"]
    assert MUSE_TELEMETRY_SOFTENER in system_prompt
    assert "final_response tanpa tool_call" in system_prompt
    assert "riwayat" in system_prompt and "vault" in system_prompt
    # The softener is Muse-only; the plain model prompt is unchanged.
    assert MUSE_TELEMETRY_SOFTENER not in build_cognitive_system_prompt()
    assert MUSE_TELEMETRY_SOFTENER not in SYSTEM_PROMPT
    assert MUSE_TELEMETRY_SOFTENER not in AUDIO_SYSTEM_PROMPT


def test_history_question_two_hops_with_tool_observation(
    bridge_on, db_session, db_engine, muse_user
):
    user, _ = muse_user
    listener = ScriptedListener(
        db_engine,
        [_tool("query_financial_ledger"), _final("Berikut riwayat pengeluaran Anda.")],
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-chat",
        json={"message": "pengeluaran saya bulan ini apa saja?"},
        headers=_auth(user),
    )
    listener.join()
    assert res.status_code == 200, res.text
    assert res.json()["reply"] == "Berikut riwayat pengeluaran Anda."
    assert listener.kinds == ["chat", "chat"]
    assert "OBSERVASI DARI query_financial_ledger" in listener.payloads[1]["text"]
    assert "pengeluaran saya bulan ini apa saja?" in listener.payloads[1]["text"]
    # One request deadline is carried across hops, not reset per hop.
    first, second = listener.deadlines
    assert abs((second - first).total_seconds()) < 1


def test_record_transaction_tool_creates_pending_draft_balance_intact(
    bridge_on, db_session, db_engine, muse_user
):
    user, account = muse_user
    listener = ScriptedListener(
        db_engine,
        [
            _tool(
                "record_transaction",
                {
                    "action": "expense",
                    "amount": 20000,
                    "account_name": "Tunai",
                    "category_name": "Makanan & Minuman",
                    "description": "kopi",
                },
            ),
            _final("Draf kopi Rp20.000 menunggu konfirmasi Anda."),
        ],
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-chat",
        json={"message": "beli kopi 20rb pakai Tunai"},
        headers=_auth(user),
    )
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["bridge_fallback"] is False
    assert data["draft"]["status"] == "PENDING"
    assert data["draft"]["amount"] == 20000
    assert data["draft"]["account_name"] == "Tunai"
    assert "OBSERVASI DARI record_transaction" in listener.payloads[1]["text"]
    db_session.expire_all()
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")
    draft = db_session.query(TransactionDraft).one()
    assert draft.status == DraftStatus.PENDING
    assert draft.user_id == user.id


def test_manage_vault_tool_same_as_normal_model(
    bridge_on, db_session, db_engine, muse_user
):
    user, _ = muse_user
    vault = Vault(
        user_id=user.id,
        name="Dana Darurat",
        vault_type=VaultType.SAVINGS,
        target_amount=Decimal("10000000.00"),
        allocated_amount=Decimal("0.00"),
        is_locked=False,
    )
    db_session.add(vault)
    db_session.commit()
    listener = ScriptedListener(
        db_engine,
        [
            _tool(
                "manage_vault",
                {
                    "action": "deposit",
                    "vault_name": "Dana Darurat",
                    "amount": 100000,
                    "account_name": "Tunai",
                },
            ),
            _final("Rp100.000 dialokasikan ke Dana Darurat."),
        ],
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-chat",
        json={"message": "nabung 100rb ke Dana Darurat dari Tunai"},
        headers=_auth(user),
    )
    listener.join()
    assert res.status_code == 200, res.text
    assert res.json()["bridge_fallback"] is False
    assert "OBSERVASI DARI manage_vault" in listener.payloads[1]["text"]
    db_session.expire_all()
    stored = db_session.query(Vault).filter(Vault.id == vault.id).one()
    assert stored.allocated_amount == Decimal("100000.00")


def test_receipt_extraction_one_job(bridge_on, db_session, db_engine, muse_user):
    user, account = muse_user
    buf = io.BytesIO()
    Image.new("RGB", (2, 2), (255, 255, 255)).save(buf, format="JPEG")
    listener = ScriptedListener(
        db_engine,
        [
            {
                "action": "expense",
                "amount": 20000,
                "account_name": "Tunai",
                "category_name": "Makanan & Minuman",
                "note": "kopi",
            }
        ],
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-receipt",
        files={"file": ("receipt.jpg", io.BytesIO(buf.getvalue()), "image/jpeg")},
        data={"message": "catat struk ini"},
        headers=_auth(user),
    )
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["bridge_fallback"] is False
    assert data["draft"]["status"] == "PENDING"
    assert data["draft"]["amount"] == 20000
    assert listener.kinds == ["receipt"]
    payload = listener.payloads[0]
    assert payload["system_prompt"] == SYSTEM_PROMPT
    assert payload["media_b64"]
    assert payload["media_mime"] == "image/jpeg"
    db_session.expire_all()
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")


def test_voice_transcription_and_extraction(bridge_on, db_session, db_engine, muse_user):
    user, _ = muse_user
    listener = ScriptedListener(
        db_engine,
        [
            {
                "transcription": "beli kopi dua puluh ribu pakai tunai",
                "action": "expense",
                "amount": 20000,
                "account_name": "Tunai",
                "category_name": "Makanan & Minuman",
                "note": "kopi",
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
        headers=_auth(user),
    )
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["bridge_fallback"] is False
    assert data["transcription"] == "beli kopi dua puluh ribu pakai tunai"
    assert data["draft"]["status"] == "PENDING"
    assert listener.kinds == ["voice"]
    payload = listener.payloads[0]
    assert payload["system_prompt"] == AUDIO_SYSTEM_PROMPT
    assert payload["media_b64"]
    assert payload["media_mime"] == "audio/webm"


def test_timeout_mid_loop_mentions_pending_draft_and_refunds(
    bridge_on, db_session, db_engine, muse_user, monkeypatch
):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 2)
    user, account = muse_user
    listener = ScriptedListener(
        db_engine,
        [
            _tool(
                "record_transaction",
                {
                    "action": "expense",
                    "amount": 20000,
                    "account_name": "Tunai",
                    "category_name": "Makanan & Minuman",
                    "description": "kopi",
                },
            ),
            None,  # hop 2 claimed but never answered
        ],
        delays=[1.2, 0],
    ).start()
    started = time.time()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-chat",
        json={"message": "beli kopi 20rb pakai Tunai"},
        headers=_auth(user),
    )
    elapsed = time.time() - started
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["bridge_fallback"] is True
    assert "PENDING" in data["reply"]
    assert data["draft"] is not None
    assert data["draft"]["status"] == "PENDING"
    # Total budget is shared across hops (1.2s hop 1 + rest), not 2s per hop.
    assert elapsed < 3.2
    db_session.expire_all()
    draft = db_session.query(TransactionDraft).one()
    assert draft.status == DraftStatus.PENDING
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")
    assert _usage_counts(db_session) == (0, 0)


def test_malformed_raw_fallback_no_draft_refund(
    bridge_on, db_session, db_engine, muse_user
):
    user, _ = muse_user
    listener = ScriptedListener(db_engine, ["ini bukan json protokol"]).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-chat",
        json={"message": "beli kopi 20rb pakai Tunai"},
        headers=_auth(user),
    )
    listener.join()
    assert res.status_code == 200, res.text
    assert res.json()["bridge_fallback"] is True
    assert res.json()["draft"] is None
    assert db_session.query(TransactionDraft).count() == 0
    assert _usage_counts(db_session) == (0, 0)


def _bridge_headers(method, path, body=b""):
    ts = int(time.time())
    nonce = uuid.uuid4().hex
    return {
        "X-Bridge-Timestamp": str(ts),
        "X-Bridge-Nonce": nonce,
        "X-Bridge-Signature": sign_bridge_request(SECRET, method, path, body, ts, nonce),
    }


def test_five_listeners_parallel_no_double_claim_sixth_rejected(
    bridge_on, db_session, db_engine
):
    from rezekify.db.models import BridgeListener

    users = []
    for i in range(5):
        other = User(
            email=f"parity_listener_{i}@rezekify.local",
            password_hash="test_hash",
            full_name=f"Listener {i}",
            monthly_cycle_day=1,
        )
        db_session.add(other)
        db_session.commit()
        users.append(other)

    results = {}

    def listener(room):
        path = f"/api/v1/bridge/next?wait=5&room={room}"
        res = TestClient(app).get(path, headers=_bridge_headers("GET", path))
        results[room] = (res.status_code, res.json())

    rooms = [f"Pameran-{i:04X}" for i in range(5)]
    threads = [threading.Thread(target=listener, args=(room,)) for room in rooms]
    for t in threads:
        t.start()
    # Wait until all five slots are registered before probing the cap.
    deadline = time.time() + 5
    while time.time() < deadline:
        db_session.expire_all()
        if db_session.query(BridgeListener).count() == 5:
            break
        time.sleep(0.05)
    assert db_session.query(BridgeListener).count() == 5

    sixth_path = "/api/v1/bridge/next?wait=0&room=Pameran-FFFF"
    sixth = TestClient(app).get(sixth_path, headers=_bridge_headers("GET", sixth_path))
    assert sixth.status_code == 429, sixth.text

    jobs = [
        enqueue_job(
            db_session,
            user_id=user.id,
            kind="chat",
            payload={"system_prompt": "s", "text": f"halo {i}"},
            idempotency_key=f"parity-listener-{i}",
        )
        for i, user in enumerate(users)
    ]
    for t in threads:
        t.join(timeout=10)
    assert not any(t.is_alive() for t in threads)
    claimed_ids = [results[room][1]["job"]["job_id"] for room in rooms]
    assert sorted(claimed_ids) == sorted(str(job.id) for job in jobs)
    assert len(set(claimed_ids)) == 5
    for room in rooms:
        payload = results[room][1]["job"]
        assert payload["kind"] == "chat"
        assert payload["system_prompt"] == "s"
        assert payload["lease_expires_at"]


def test_same_room_reconnect_supersedes_own_slot(bridge_on, db_session):
    result = {}

    def old_listener():
        path = "/api/v1/bridge/next?wait=5&room=Pameran-AAAA"
        res = TestClient(app).get(path, headers=_bridge_headers("GET", path))
        result["json"] = res.json()

    thread = threading.Thread(target=old_listener)
    thread.start()
    time.sleep(0.7)
    path = "/api/v1/bridge/next?wait=0&room=Pameran-AAAA"
    res = TestClient(app).get(path, headers=_bridge_headers("GET", path))
    assert res.status_code == 200
    assert res.json() == {"job": None}
    thread.join(timeout=10)
    assert not thread.is_alive()
    assert result["json"] == {"job": None, "superseded": True}


def test_invalid_room_code_422(bridge_on):
    path = "/api/v1/bridge/next?wait=0&room=room%20jahat"
    res = TestClient(app).get(path, headers=_bridge_headers("GET", path))
    assert res.status_code == 422


def test_mode_off_bridge_next_404(monkeypatch):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", False)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", SECRET)
    path = "/api/v1/bridge/next?wait=0&room=Pameran-AAAA"
    res = TestClient(app).get(path, headers=_bridge_headers("GET", path))
    assert res.status_code == 404
