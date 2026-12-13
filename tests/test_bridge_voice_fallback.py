"""Voice bridge path: sync callers enqueue too; fallback reasons logged.

Grant tried voice twice on the PR #13 deployment and got the Muse
fallback both times with no voice job recorded by the pool. The
async web path enqueues kind=voice correctly, but the sync seams
(_run_shared_audio/_run_shared_input) returned the fallback without
ever enqueueing -- a latent bug for any sync caller. These tests pin
the sync path end to end and the fallback-reason logging (reason +
kind only, never payload content) that makes the next failure
diagnosable from backend logs.
"""

import asyncio
import json
import logging
import threading
from decimal import Decimal

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from rezekify.agent.orchestrator import AgentOrchestrator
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
    TransactionDraft,
    UserSettings,
)
from rezekify.services import bridge_visitor
from rezekify.services.bridge_jobs import QueueFull, UserJobActive, claim_next_job, complete_job

SECRET = "test-bridge-secret-at-least-32-chars-long!!"
WEBM = b"\x1a\x45\xdf\xa3fake-webm-audio-bytes"


@pytest.fixture(scope="function")
def db_engine(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path}/voice_fallback.db",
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
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 20)


@pytest.fixture
def muse_user(db_session, sample_user):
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
    def __init__(self, db_engine, script, room="Pameran-VOICE"):
        self.db_engine = db_engine
        self.room = room
        self.script = list(script)
        self.kinds = []
        self.payloads = []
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
        self.thread.join(timeout=25)
        assert not self.thread.is_alive()


VOICE_EXTRACTION = {
    "transcription": "beli kopi dua puluh ribu pakai BCA",
    "action": "expense",
    "amount": 20000,
    "account_name": "BCA",
    "category_name": "Makanan & Minuman",
    "note": "kopi",
}


def test_sync_handle_voice_enqueues_voice_job_and_drafts(
    bridge_on, db_session, db_engine, muse_user
):
    """Sync seam must enqueue kind=voice, not fall back silently."""
    user, account = muse_user
    listener = RoomListener(db_engine, [VOICE_EXTRACTION]).start()
    orchestrator = AgentOrchestrator(db_session)
    result = orchestrator.handle_voice(
        user_id=user.id, audio_bytes=WEBM, mime_type="audio/webm"
    )
    listener.join()
    assert listener.kinds == ["voice"], listener.kinds
    assert result.get("bridge_fallback") is not True, result
    assert result["draft"]["status"] == "PENDING"
    assert result["draft"]["amount"] == 20000
    db_session.expire_all()
    job = db_session.query(AiJob).one()
    assert job.kind == "voice"
    draft = db_session.query(TransactionDraft).one()
    assert draft.status == DraftStatus.PENDING
    balance = db_session.query(Account).filter(Account.id == account.id).one()
    assert balance.current_balance == Decimal("1000000.00")


def test_sync_handle_message_enqueues_chat_job(bridge_on, db_session, db_engine, muse_user):
    user, _ = muse_user
    listener = RoomListener(
        db_engine,
        [{"thought": "sapa", "final_response": "Halo!"}],
        room="Pameran-SYNCCHAT",
    ).start()
    orchestrator = AgentOrchestrator(db_session)
    reply = orchestrator.handle_message(user_id=user.id, text="halo")
    listener.join()
    assert listener.kinds == ["chat"], listener.kinds
    assert "Halo" in reply
    assert "sedang sibuk" not in reply


def test_fallback_reasons_logged_without_payload(
    bridge_on, db_session, muse_user, monkeypatch, caplog
):
    user, _ = muse_user

    def raise_queue_full(*args, **kwargs):
        raise QueueFull("penuh")

    def raise_user_active(*args, **kwargs):
        raise UserJobActive("aktif")

    for raiser, reason in (
        (raise_queue_full, "queue_full"),
        (raise_user_active, "user_active"),
    ):
        monkeypatch.setattr(bridge_visitor, "enqueue_job", raiser)
        with caplog.at_level(logging.WARNING, logger="rezekify.services.bridge_visitor"):
            result = asyncio.run(
                bridge_visitor.run_muse_job(
                    db_session,
                    user.id,
                    kind="voice",
                    system_prompt="prompt rahasia pengguna",
                    text="isi pesan rahasia",
                    media_bytes=WEBM,
                    media_mime="audio/webm",
                )
            )
        assert result["bridge_fallback"] is True
        assert result.get("fallback_reason") == reason
        # Fast shape: rejected before/at enqueue, no job row, ~0ms.
        assert result["fallback_elapsed_ms"] < 1000
        assert "elapsed_ms=" in caplog.text
        assert reason in caplog.text
        assert "voice" in caplog.text
        assert "rahasia" not in caplog.text
        caplog.clear()


def test_fallback_timeout_logged(bridge_on, db_session, muse_user, monkeypatch, caplog):
    user, _ = muse_user
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 2)
    with caplog.at_level(logging.WARNING, logger="rezekify.services.bridge_visitor"):
        result = asyncio.run(
            bridge_visitor.run_muse_job(
                db_session,
                user.id,
                kind="voice",
                system_prompt="s",
                text="halo",
                media_bytes=WEBM,
                media_mime="audio/webm",
            )
        )
    assert result["bridge_fallback"] is True
    assert result.get("fallback_reason") == "timeout"
    # Slow shape: job was enqueued and waited out the budget.
    assert result["fallback_elapsed_ms"] >= 1500
    assert "timeout" in caplog.text
    db_session.expire_all()
    job = db_session.query(AiJob).one()
    assert job.kind == "voice"
    assert job.status == "expired"


def test_fallback_malformed_logged(
    bridge_on, db_session, db_engine, muse_user, caplog
):
    user, _ = muse_user
    listener = RoomListener(db_engine, ["bukan json sama sekali"]).start()
    with caplog.at_level(logging.WARNING, logger="rezekify.services.bridge_visitor"):
        result = asyncio.run(
            bridge_visitor.run_muse_job(
                db_session,
                user.id,
                kind="voice",
                system_prompt="s",
                text="halo",
                media_bytes=WEBM,
                media_mime="audio/webm",
            )
        )
    listener.join()
    assert result["bridge_fallback"] is True
    assert result.get("fallback_reason") == "malformed"
    assert "malformed" in caplog.text
    assert "bukan json" not in caplog.text
