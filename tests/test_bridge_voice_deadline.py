"""Voice gets a longer Muse bridge deadline than chat/receipt.

Live evidence 13 Dec 2026: a voice job entered the pool, was
processed in one hop, but its result was rejected 409 because the
lease had expired -- voice processing (download + transcription +
extraction) exceeded the shared 85s visitor deadline. Grant decided
to extend the wait for voice only: BRIDGE_VOICE_WAIT_SECONDS
(default 150), chat/receipt keep BRIDGE_WAIT_SECONDS (85). The lease
and the signed media URL must outlive the voice deadline, and a
result that lands after the old 85s budget but before the voice
deadline must be accepted, not 409.
"""

import asyncio
import json
import threading
import time
from datetime import timedelta, timezone

from sqlalchemy.orm import sessionmaker

from rezekify.api.v1.bridge_router import MEDIA_URL_TTL_SECONDS
from rezekify.core.config import Settings, settings
from rezekify.db.models import AiJob
from rezekify.services import bridge_visitor
from rezekify.services.bridge_jobs import claim_next_job, complete_job, enqueue_job, utc_now

WEBM = b"\x1a\x45\xdf\xa3fake-webm-audio-bytes"
EXTRACTION = {
    "transcription": "beli kopi dua puluh ribu",
    "action": "expense",
    "amount": 20000,
    "account_name": "BCA",
    "category_name": "Makanan",
    "note": "kopi",
}


def _aware(dt):
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def test_voice_wait_default_longer_than_chat():
    cfg = Settings(_env_file=None)
    assert cfg.BRIDGE_WAIT_SECONDS == 85
    assert cfg.BRIDGE_VOICE_WAIT_SECONDS == 150
    assert cfg.BRIDGE_VOICE_WAIT_SECONDS > cfg.BRIDGE_WAIT_SECONDS


def test_media_ttl_outlives_voice_deadline():
    cfg = Settings(_env_file=None)
    assert MEDIA_URL_TTL_SECONDS > cfg.BRIDGE_VOICE_WAIT_SECONDS


def test_enqueue_voice_deadline_and_lease_follow_voice_budget(
    db_session, sample_user, monkeypatch
):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 85)
    monkeypatch.setattr(settings, "BRIDGE_VOICE_WAIT_SECONDS", 150)
    before = utc_now()
    job = enqueue_job(
        db_session,
        user_id=sample_user.id,
        kind="voice",
        payload={"system_prompt": "x", "text": "y"},
        idempotency_key="voice-deadline-1",
    )
    deadline = _aware(job.deadline_at)
    assert before + timedelta(seconds=145) <= deadline <= before + timedelta(seconds=155)

    claimed = claim_next_job(db_session, lease_seconds=120, room="Pameran-VD1")
    assert claimed is not None and claimed.id == job.id
    lease = _aware(claimed.lease_expires_at)
    # Lease must cover the whole voice deadline (+grace), not stop at
    # the old 120s lease / 85s deadline that produced the live 409.
    assert lease >= deadline
    assert lease > before + timedelta(seconds=120)


def test_enqueue_chat_deadline_unchanged(db_session, sample_user, monkeypatch):
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 85)
    monkeypatch.setattr(settings, "BRIDGE_VOICE_WAIT_SECONDS", 150)
    before = utc_now()
    job = enqueue_job(
        db_session,
        user_id=sample_user.id,
        kind="chat",
        payload={"system_prompt": "x", "text": "y"},
        idempotency_key="chat-deadline-1",
    )
    deadline = _aware(job.deadline_at)
    assert before + timedelta(seconds=80) <= deadline <= before + timedelta(seconds=90)


def test_slow_voice_result_after_old_budget_accepted(
    db_session, db_engine, sample_user, monkeypatch
):
    """Scaled-down budgets: chat budget 1s, voice budget 10s; the room
    answers at ~2.5s (past the old budget) and must be accepted."""
    monkeypatch.setattr(settings, "EXHIBITION_MODE", True)
    monkeypatch.setattr(settings, "BRIDGE_WAIT_SECONDS", 1)
    monkeypatch.setattr(settings, "BRIDGE_VOICE_WAIT_SECONDS", 10)

    def room():
        session = sessionmaker(bind=db_engine)()
        try:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                job = claim_next_job(session, lease_seconds=120, room="Pameran-VD2")
                if job is not None:
                    time.sleep(2.5)
                    complete_job(
                        session,
                        job.id,
                        {"status": "done", "raw": json.dumps(EXTRACTION)},
                    )
                    return
                time.sleep(0.05)
        finally:
            session.close()

    thread = threading.Thread(target=room, daemon=True)
    thread.start()
    started = time.monotonic()
    result = asyncio.run(
        bridge_visitor.run_muse_job(
            db_session,
            sample_user.id,
            kind="voice",
            system_prompt="x",
            text="y",
            media_bytes=WEBM,
            media_mime="audio/webm",
        )
    )
    elapsed = time.monotonic() - started
    thread.join(timeout=10)
    assert result.get("bridge_fallback") is not True, result
    assert result["amount"] == 20000
    assert elapsed > 1  # past the old shared budget, inside voice budget
    db_session.expire_all()
    job = db_session.query(AiJob).one()
    assert job.status == "done"
