"""create_account tool: copilot creates a named-but-missing account.

Grant 13 Dec 2026: account creation joins PR #14's create_category
pattern; edit/delete transaction stay post-exhibition. The tool is
deterministic and user-scoped, idempotent on exact case-insensitive
name, refuses to silently merge similar names (BCA vs BCA Syariah),
starts at zero balance, and receipt/voice extraction creates a
named source account before the PENDING draft. Account + category
both new needs 4 ReAct turns (create_account -> create_category ->
record -> final), so the loop ceiling must allow it.
"""

import io
import json
import threading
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
from rezekify.core.config import settings
from rezekify.core.security import create_access_token
from rezekify.db.models import (
    Account,
    AccountType,
    AIProvider,
    Base,
    Category,
    CategoryType,
    DraftStatus,
    TransactionDraft,
    User,
    UserSettings,
)
from rezekify.gateway.telegram_bot import TelegramGateway, clear_dedup_cache
from rezekify.services.bridge_jobs import claim_next_job, complete_job

SECRET = "test-bridge-secret-at-least-32-chars-long!!"
CHAT_ID = 515151


@pytest.fixture(scope="function")
def db_engine(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path}/create_account.db",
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
    clear_dedup_cache()
    try:
        yield
    finally:
        clear_dedup_cache()
        if old is not None:
            app.dependency_overrides[get_db] = old
        else:
            app.dependency_overrides.pop(get_db, None)


@pytest.fixture
def bridge_on(monkeypatch):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", True)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", SECRET)
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 10)
    monkeypatch.setattr(settings, "TELEGRAM_WEBHOOK_SECRET", "")
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "test-bot-token")


@pytest.fixture
def muse_user(db_session, sample_user):
    sample_user.telegram_chat_id = CHAT_ID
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


class RoomListener:
    def __init__(self, db_engine, script, room="Pameran-ACCT"):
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


def test_create_account_tool_registered_and_prompt_teaches_it():
    names = [t["name"] for t in AGENT_TOOL_DEFINITIONS]
    assert "create_account" in names
    prompt = build_cognitive_system_prompt(
        user_context={
            "operational_free_cash": 1000000,
            "daily_safe_runway": 50000,
            "days_remaining": 20,
            "health_status": "AMAN",
            "upcoming_bills": [],
            "categories": {"EXPENSE": ["Makanan & Minuman"], "INCOME": []},
            "accounts": ["BCA"],
        }
    )
    assert "create_account" in prompt
    assert "BCA" in prompt
    assert "DANA" in prompt  # explicit example
    assert "manual" in prompt.lower()


def test_create_account_new_zero_balance_then_duplicate_idempotent(
    db_session, muse_user
):
    user, _ = muse_user
    dispatcher = AgentToolDispatcher(db_session)
    first = dispatcher.dispatch(user.id, "create_account", {"name": "  DANA  "})
    assert first["status"] == "success", first
    assert first["created"] is True
    assert first["account"]["name"] == "DANA"
    assert first["account"]["account_type"] == "EWALLET"
    assert Decimal(str(first["account"]["current_balance"])) == Decimal("0")

    again = dispatcher.dispatch(user.id, "create_account", {"name": "dana"})
    assert again["status"] == "success", again
    assert again["created"] is False
    assert again["account"]["id"] == first["account"]["id"]
    assert (
        db_session.query(Account)
        .filter(Account.user_id == user.id, Account.name.ilike("dana"))
        .count()
        == 1
    )


def test_create_account_explicit_type_and_cash_inference(db_session, muse_user):
    user, _ = muse_user
    dispatcher = AgentToolDispatcher(db_session)
    tunai = dispatcher.dispatch(user.id, "create_account", {"name": "Tunai"})
    assert tunai["account"]["account_type"] == "CASH", tunai
    mandiri = dispatcher.dispatch(
        user.id, "create_account", {"name": "Mandiri", "account_type": "BANK"}
    )
    assert mandiri["account"]["account_type"] == "BANK", mandiri


def test_create_account_similar_name_not_silently_merged(db_session, muse_user):
    user, _ = muse_user
    db_session.add(
        Account(
            user_id=user.id,
            name="BCA Syariah",
            account_type=AccountType.BANK,
            current_balance=Decimal("500000.00"),
            is_active=True,
        )
    )
    db_session.commit()
    dispatcher = AgentToolDispatcher(db_session)
    # Exact BCA already exists -> idempotent, not similar-blocked.
    exact = dispatcher.dispatch(user.id, "create_account", {"name": "bca"})
    assert exact["status"] == "success" and exact["created"] is False, exact
    # "Syariah" alone is similar to BCA Syariah -> ask, do not create.
    similar = dispatcher.dispatch(user.id, "create_account", {"name": "Syariah"})
    assert similar["status"] in ("ambiguous", "similar"), similar
    assert "BCA Syariah" in json.dumps(similar)
    assert (
        db_session.query(Account)
        .filter(Account.user_id == user.id, Account.name == "Syariah")
        .count()
        == 0
    )


def test_create_account_invalid_rejected(db_session, muse_user):
    user, _ = muse_user
    dispatcher = AgentToolDispatcher(db_session)
    for args in (
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 101},
        {"name": "DANA%"},
        {"name": "DANA_2026"},
        {"name": "DANA\njahat"},
        {"name": 12345},
        {"name": "Kartu Kredit", "account_type": "LIABILITY"},
        {"name": "DANA", "account_type": "CRYPTO"},
    ):
        result = dispatcher.dispatch(user.id, "create_account", args)
        assert result["status"] == "error", (args, result)
    assert (
        db_session.query(Account)
        .filter(Account.user_id == user.id, Account.name.ilike("%dana%"))
        .count()
        == 0
    )


def test_create_account_scoped_to_request_user(db_session, muse_user):
    user, _ = muse_user
    other = User(
        email="other_acct@rezekify.local",
        password_hash="test_hash",
        full_name="Other",
        monthly_cycle_day=1,
    )
    db_session.add(other)
    db_session.commit()
    db_session.add(
        Account(
            user_id=other.id,
            name="DANA",
            account_type=AccountType.EWALLET,
            current_balance=Decimal("777000.00"),
            is_active=True,
        )
    )
    db_session.commit()

    dispatcher = AgentToolDispatcher(db_session)
    result = dispatcher.dispatch(user.id, "create_account", {"name": "DANA"})
    assert result["status"] == "success" and result["created"] is True, result
    mine = (
        db_session.query(Account)
        .filter(Account.user_id == user.id, Account.name == "DANA")
        .one()
    )
    assert mine.current_balance == Decimal("0.00")
    theirs = (
        db_session.query(Account)
        .filter(Account.user_id == other.id, Account.name == "DANA")
        .one()
    )
    assert theirs.current_balance == Decimal("777000.00")


def test_create_account_reactivates_inactive_exact(db_session, muse_user):
    user, _ = muse_user
    db_session.add(
        Account(
            user_id=user.id,
            name="OVO",
            account_type=AccountType.EWALLET,
            current_balance=Decimal("10000.00"),
            is_active=False,
        )
    )
    db_session.commit()
    dispatcher = AgentToolDispatcher(db_session)
    result = dispatcher.dispatch(user.id, "create_account", {"name": "ovo"})
    assert result["status"] == "success", result
    assert result["created"] is False
    db_session.expire_all()
    ovo = db_session.query(Account).filter(Account.name == "OVO").one()
    assert ovo.is_active is True
    assert ovo.current_balance == Decimal("10000.00")


def test_account_and_category_both_new_four_hops_pending_draft(
    bridge_on, db_session, db_engine, muse_user
):
    """Booth case: no DANA account, no Pulsa category, one message."""
    user, bca = muse_user
    listener = RoomListener(
        db_engine,
        [
            _tool("create_account", {"name": "DANA"}),
            _tool("create_category", {"name": "Pulsa", "category_type": "EXPENSE"}),
            _tool(
                "record_transaction",
                {
                    "action": "expense",
                    "amount": 25500,
                    "account_name": "DANA",
                    "category_name": "Pulsa",
                    "description": "pulsa",
                },
            ),
            {
                "thought": "selesai",
                "final_response": "Akun DANA dan kategori Pulsa dibuat, draf menunggu konfirmasi.",
            },
        ],
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-chat",
        json={"message": "catat pulsa 25.500 dari DANA kategori Pulsa"},
        headers={"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"},
    )
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["bridge_fallback"] is False
    assert data["draft"]["status"] == "PENDING"
    assert data["draft"]["account_name"] == "DANA"
    assert data["draft"]["category_name"] == "Pulsa"
    assert listener.claimed_rooms == ["Pameran-ACCT"] * 4
    assert "OBSERVASI DARI create_account" in listener.payloads[1]["text"]
    # Account list in prompt lets the model see DANA was missing.
    assert "BCA" in listener.payloads[0]["system_prompt"]

    db_session.expire_all()
    dana = db_session.query(Account).filter(Account.name == "DANA").one()
    assert dana.current_balance == Decimal("0.00")
    assert dana.account_type == AccountType.EWALLET
    draft = db_session.query(TransactionDraft).one()
    assert draft.status == DraftStatus.PENDING
    assert draft.account_id == dana.id
    balance = db_session.query(Account).filter(Account.id == bca.id).one()
    assert balance.current_balance == Decimal("1000000.00")


def test_receipt_extraction_new_account_and_category_before_draft(
    bridge_on, db_session, db_engine, muse_user
):
    user, bca = muse_user
    buf = io.BytesIO()
    Image.new("RGB", (2, 2), (255, 255, 255)).save(buf, format="JPEG")
    listener = RoomListener(
        db_engine,
        [
            {
                "action": "expense",
                "amount": 25500,
                "account_name": "DANA",
                "category_name": "Pulsa",
                "note": "pulsa",
            }
        ],
        room="Pameran-STRUK2",
    ).start()
    res = TestClient(app).post(
        "/api/v1/dashboard/ai-receipt",
        files={"file": ("receipt.jpg", io.BytesIO(buf.getvalue()), "image/jpeg")},
        data={"message": "catat struk ini dari DANA"},
        headers={"Authorization": f"Bearer {create_access_token({'sub': str(user.id)})}"},
    )
    listener.join()
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["draft"]["status"] == "PENDING"
    assert data["draft"]["account_name"] == "DANA"
    assert data["draft"]["category_name"] == "Pulsa"
    db_session.expire_all()
    assert db_session.query(Account).filter(Account.name == "DANA").count() == 1
    balance = db_session.query(Account).filter(Account.id == bca.id).one()
    assert balance.current_balance == Decimal("1000000.00")


def test_voice_extraction_new_account_before_draft(
    bridge_on, db_session, db_engine, muse_user
):
    user, bca = muse_user
    listener = RoomListener(
        db_engine,
        [
            {
                "transcription": "beli pulsa dua puluh lima ribu lima ratus pakai DANA",
                "action": "expense",
                "amount": 25500,
                "account_name": "DANA",
                "category_name": "Makanan & Minuman",
                "note": "pulsa",
            }
        ],
        room="Pameran-SUARA2",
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
    assert data["draft"]["account_name"] == "DANA"
    db_session.expire_all()
    assert db_session.query(Account).filter(Account.name == "DANA").count() == 1


def test_extraction_similar_account_not_created(db_session, muse_user):
    user, _ = muse_user
    db_session.add(
        Account(
            user_id=user.id,
            name="BCA Syariah",
            account_type=AccountType.BANK,
            current_balance=Decimal("500000.00"),
            is_active=True,
        )
    )
    db_session.commit()
    orchestrator = AgentOrchestrator(db_session)
    res = orchestrator._execute_action(
        user.id,
        {
            "action": "expense",
            "amount": 25500,
            "account_name": "Syariah",
            "category_name": "Makanan & Minuman",
            "note": "makan",
        },
        "makan pakai Syariah",
    )
    assert res["draft"] is None
    db_session.expire_all()
    assert db_session.query(Account).filter(Account.name == "Syariah").count() == 0


def test_telegram_create_account_then_pending_draft(
    bridge_on, db_session, db_engine, muse_user
):
    user, bca = muse_user
    listener = RoomListener(
        db_engine,
        [
            _tool("create_account", {"name": "DANA"}),
            _tool(
                "record_transaction",
                {
                    "action": "expense",
                    "amount": 25500,
                    "account_name": "DANA",
                    "category_name": "Makanan & Minuman",
                    "description": "pulsa",
                },
            ),
            {"thought": "selesai", "final_response": "Akun DANA dibuat, draf menunggu konfirmasi."},
        ],
        room="Pameran-TGACCT",
    ).start()
    gateway = TelegramGateway(db_session)
    reply = gateway.process_text_message(
        chat_id=CHAT_ID, text="catat pulsa 25.500 dari DANA"
    )
    listener.join()
    assert "Draf Transaksi" in reply
    assert "/konfirmasi" in reply
    db_session.expire_all()
    dana = db_session.query(Account).filter(Account.name == "DANA").one()
    assert dana.current_balance == Decimal("0.00")
    draft = db_session.query(TransactionDraft).one()
    assert draft.status == DraftStatus.PENDING
    assert draft.account_id == dana.id
    balance = db_session.query(Account).filter(Account.id == bca.id).one()
    assert balance.current_balance == Decimal("1000000.00")
