"""Muse on Telegram: same orchestrator/bridge as web, webhook ack-first.

During exhibition mode Muse is listed/selectable in /model and AI
messages (text/photo/voice) run through the same Muse bridge queue
as web. The webhook acknowledges AI updates immediately and processes
them in a background task with its own DB session, sending a
"sedang memproses" placeholder before the final reply. Duplicate
updates never create a second job; quota is refunded on fallback.
"""

import asyncio
import io
import json
import threading
import time
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.core.config import settings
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
    UserDailyAIUsage,
    UserSettings,
)
from rezekify.gateway.telegram_bot import TelegramGateway, clear_dedup_cache
from rezekify.services.bridge_jobs import claim_next_job, complete_job

SECRET = "test-bridge-secret-0123456789abcdef"
CHAT_ID = 424242


@pytest.fixture(scope="function")
def db_engine(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path}/telegram_muse.db",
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
    def __init__(self, db_engine, script, room="Pameran-TG01"):
        self.db_engine = db_engine
        self.room = room
        self.script = list(script)
        self.payloads = []
        self.kinds = []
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
                self.kinds.append(job.kind)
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


def _usage_counts(db_session):
    db_session.expire_all()
    return (
        sum(int(r.request_count or 0) for r in db_session.query(UserDailyAIUsage).all()),
        sum(
            int(r.request_count or 0)
            for r in db_session.query(PlatformDailyAIUsage).all()
        ),
    )


def test_model_lists_and_selects_muse_only_when_exhibition_on(
    bridge_on, db_session, muse_user, monkeypatch
):
    gateway = TelegramGateway(db_session)
    listing = gateway.process_text_message(chat_id=CHAT_ID, text="/model")
    assert "Muse" in listing
    # Muse is the active model, marked in the listing.
    muse_line = next(line for line in listing.splitlines() if "Muse" in line)
    assert "✅" in muse_line
    muse_idx = int(muse_line.split("]")[0].strip("["))

    # Switch away and back to Muse through /model.
    auto_reply = gateway.process_text_message(chat_id=CHAT_ID, text="/model 0")
    assert "Auto" in auto_reply
    back = gateway.process_text_message(chat_id=CHAT_ID, text=f"/model {muse_idx}")
    assert "Muse" in back
    db_session.expire_all()
    rec = db_session.query(UserSettings).one()
    assert rec.ai_model == "muse"

    # Exhibition off: Muse disappears from the listing (old behavior).
    monkeypatch.setattr(settings, "EXHIBITION_MODE", False)
    listing_off = gateway.process_text_message(chat_id=CHAT_ID, text="/model")
    assert "Muse" not in listing_off


def test_telegram_text_muse_processed_draft_and_confirm(
    bridge_on, db_session, db_engine, muse_user
):
    user, account = muse_user
    listener = RoomListener(
        db_engine,
        [
            _tool(
                "record_transaction",
                {
                    "action": "expense",
                    "amount": 20000,
                    "account_name": "BCA",
                    "category_name": "Makanan & Minuman",
                    "description": "kopi",
                },
            ),
            {"thought": "selesai", "final_response": "Draf kopi menunggu konfirmasi."},
        ],
    ).start()
    gateway = TelegramGateway(db_session)
    reply = gateway.process_text_message(
        chat_id=CHAT_ID, text="beli kopi 20rb pakai BCA"
    )
    listener.join()
    assert "hanya tersedia lewat web" not in reply
    assert "Draf Transaksi" in reply
    assert "/konfirmasi" in reply
    assert listener.kinds == ["chat", "chat"]

    db_session.expire_all()
    draft = db_session.query(TransactionDraft).one()
    assert draft.status == DraftStatus.PENDING
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")

    confirm = gateway.process_text_message(
        chat_id=CHAT_ID, text=f"/konfirmasi {draft.id}"
    )
    assert "Transaksi tercatat" in confirm
    db_session.expire_all()
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("980000.00")


def test_telegram_photo_muse_processed_draft(
    bridge_on, db_session, db_engine, muse_user
):
    user, account = muse_user
    buf = io.BytesIO()
    Image.new("RGB", (2, 2), (255, 255, 255)).save(buf, format="JPEG")
    listener = RoomListener(
        db_engine,
        [
            {
                "action": "expense",
                "amount": 20000,
                "account_name": "BCA",
                "category_name": "Makanan & Minuman",
                "note": "kopi",
            }
        ],
    ).start()
    gateway = TelegramGateway(db_session)
    reply = gateway.process_photo_message(
        chat_id=CHAT_ID, image_bytes=buf.getvalue(), caption="catat struk ini"
    )
    listener.join()
    assert "hanya tersedia lewat web" not in reply
    assert "Draf Transaksi" in reply
    assert listener.kinds == ["receipt"]
    assert listener.payloads[0]["media_b64"]
    db_session.expire_all()
    assert db_session.query(TransactionDraft).one().status == DraftStatus.PENDING
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")


def test_telegram_voice_muse_processed_draft(
    bridge_on, db_session, db_engine, muse_user
):
    user, account = muse_user
    listener = RoomListener(
        db_engine,
        [
            {
                "transcription": "beli kopi dua puluh ribu pakai BCA",
                "action": "expense",
                "amount": 20000,
                "account_name": "BCA",
                "category_name": "Makanan & Minuman",
                "note": "kopi",
            }
        ],
    ).start()
    gateway = TelegramGateway(db_session)
    reply = gateway.process_voice_message(
        chat_id=CHAT_ID, audio_bytes=b"\x1a\x45\xdf\xa3fake-webm-audio-bytes"
    )
    listener.join()
    assert "hanya tersedia lewat web" not in reply
    assert "Transkripsi" in reply
    assert "Draf Transaksi" in reply
    assert listener.kinds == ["voice"]
    assert listener.payloads[0]["media_b64"]
    db_session.expire_all()
    assert db_session.query(TransactionDraft).one().status == DraftStatus.PENDING


def test_webhook_acks_before_slow_orchestrator_finishes(
    bridge_on, db_session, muse_user, monkeypatch
):
    from rezekify.api.v1 import gateway_router

    sent = []
    monkeypatch.setattr(
        gateway_router,
        "send_telegram_message",
        lambda chat_id, text: sent.append((chat_id, text)) or True,
    )

    async def slow_handle(self, update, **kwargs):
        await asyncio.sleep(5)
        return "selesai lambat"

    monkeypatch.setattr(TelegramGateway, "handle_update_async", slow_handle)

    class FakeBackgroundTasks:
        def __init__(self):
            self.tasks = []

        def add_task(self, func, *args, **kwargs):
            self.tasks.append((func, args, kwargs))

    fake = FakeBackgroundTasks()
    payload = {
        "update_id": 91001,
        "message": {"chat": {"id": CHAT_ID}, "text": "beli kopi 20rb pakai BCA"},
    }
    started = time.time()
    result = gateway_router.telegram_webhook(
        background_tasks=fake,
        payload=payload,
        x_telegram_bot_api_secret_token=None,
        db=db_session,
        key_pool=None,
    )
    elapsed = time.time() - started
    assert elapsed < 1.0
    assert result["status"] == "ok"
    assert len(fake.tasks) == 1
    # Nothing processed or sent before the background task runs.
    assert sent == []
    assert db_session.query(AiJob).count() == 0


def _wire_background(monkeypatch, db_engine):
    from rezekify.api.v1 import gateway_router

    sent = []
    monkeypatch.setattr(
        gateway_router,
        "send_telegram_message",
        lambda chat_id, text: sent.append((chat_id, text)) or True,
    )
    monkeypatch.setattr(
        gateway_router,
        "_session_factory",
        sessionmaker(autocommit=False, autoflush=False, bind=db_engine),
    )
    return sent


def test_webhook_ai_background_placeholder_then_final_draft(
    bridge_on, db_session, db_engine, muse_user, monkeypatch
):
    sent = _wire_background(monkeypatch, db_engine)
    listener = RoomListener(
        db_engine,
        [
            _tool(
                "record_transaction",
                {
                    "action": "expense",
                    "amount": 20000,
                    "account_name": "BCA",
                    "category_name": "Makanan & Minuman",
                    "description": "kopi",
                },
            ),
            {"thought": "selesai", "final_response": "Draf kopi menunggu konfirmasi."},
        ],
    ).start()
    payload = {
        "update_id": 91002,
        "message": {"chat": {"id": CHAT_ID}, "text": "beli kopi 20rb pakai BCA"},
    }
    resp = TestClient(app).post("/api/v1/gateway/telegram/webhook", json=payload)
    listener.join()
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "ok"
    # Placeholder first, final draft card after processing.
    assert len(sent) == 2
    assert sent[0][0] == CHAT_ID and "memproses" in sent[0][1].lower()
    assert "Draf Transaksi" in sent[1][1]
    db_session.expire_all()
    assert db_session.query(TransactionDraft).one().status == DraftStatus.PENDING


def test_webhook_duplicate_update_creates_one_job(
    bridge_on, db_session, db_engine, muse_user, monkeypatch
):
    sent = _wire_background(monkeypatch, db_engine)
    listener = RoomListener(
        db_engine, [{"thought": "cukup", "final_response": "Halo!"}]
    ).start()
    payload = {
        "update_id": 91003,
        "message": {"chat": {"id": CHAT_ID}, "text": "halo"},
    }
    client = TestClient(app)
    resp1 = client.post("/api/v1/gateway/telegram/webhook", json=payload)
    resp2 = client.post("/api/v1/gateway/telegram/webhook", json=payload)
    listener.join()
    assert resp1.status_code == 200 and resp2.status_code == 200
    assert "duplikat" in resp2.json()["result"]
    # One placeholder + one final, exactly one bridge job.
    assert len(sent) == 2
    db_session.expire_all()
    assert db_session.query(AiJob).count() == 1


def test_placeholder_failure_does_not_block_final_reply(
    bridge_on, db_session, db_engine, muse_user, monkeypatch
):
    from rezekify.api.v1 import gateway_router

    sent = []
    calls = {"n": 0}

    def flaky_send(chat_id, text):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("telegram down")
        sent.append((chat_id, text))
        return True

    monkeypatch.setattr(gateway_router, "send_telegram_message", flaky_send)
    monkeypatch.setattr(
        gateway_router,
        "_session_factory",
        sessionmaker(autocommit=False, autoflush=False, bind=db_engine),
    )
    listener = RoomListener(
        db_engine, [{"thought": "cukup", "final_response": "Halo dari Muse!"}]
    ).start()
    payload = {
        "update_id": 91004,
        "message": {"chat": {"id": CHAT_ID}, "text": "halo"},
    }
    resp = TestClient(app).post("/api/v1/gateway/telegram/webhook", json=payload)
    listener.join()
    assert resp.status_code == 200, resp.text
    assert len(sent) == 1
    assert "Halo dari Muse" in sent[0][1]


def test_telegram_muse_fallback_refunds_quota(
    bridge_on, db_session, muse_user, monkeypatch
):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 2)
    gateway = TelegramGateway(db_session)
    # No listener: the job times out and the honest fallback is sent.
    reply = gateway.process_text_message(chat_id=CHAT_ID, text="halo Muse")
    assert "Muse sedang sibuk" in reply
    assert _usage_counts(db_session) == (0, 0)


def test_exhibition_off_stored_muse_routes_auto_not_rejected(
    db_session, muse_user, monkeypatch
):
    monkeypatch.setattr(settings, "EXHIBITION_MODE", False)
    monkeypatch.setattr(settings, "BRIDGE_HMAC_SECRET", SECRET)
    gateway = TelegramGateway(db_session)
    reply = gateway.process_text_message(chat_id=CHAT_ID, text="halo")
    assert "hanya tersedia lewat web" not in reply
    db_session.expire_all()
    assert db_session.query(AiJob).count() == 0
