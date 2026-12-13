"""Visitor side of the Muse bridge: enqueue, wait, honest fallback.

The visitor request is held (API-gateway-like) until the job finishes
or BRIDGE_WAIT_SECONDS passes. Queue-full, an already-active job, a
failed/expired job, and timeout all return the same honest fallback
reply instead of a raw error (the caller refunds the reserved shared
quota unit on fallback; no provider pool is touched).
"""

import asyncio
import base64
import json
import time
import uuid
from typing import Any, Dict, Optional
from uuid import UUID

from sqlalchemy.orm import Session, sessionmaker

from rezekify.core.config import settings
from rezekify.db.models import Account, Category
from rezekify.services.bridge_jobs import (
    QueueFull,
    UserJobActive,
    clear_result_json,
    enqueue_job,
    expire_job_on_timeout,
    expire_stale_jobs,
    get_job,
)

FALLBACK_REPLY = (
    "Muse sedang sibuk atau tidak menjawab saat ini. "
    "Silakan pilih model lain (provider biasa) di pemilih model, "
    "atau catat transaksi secara manual."
)
DEFAULT_DRAFT_REPLY = (
    "Draf transaksi dibuat oleh Muse. Periksa lalu konfirmasi untuk mencatatnya."
)
POLL_INTERVAL_SECONDS = 0.5


def _poll_job_snapshot(bind, job_id: UUID):
    """(status, result_json) read on a fresh session; safe in a thread.

    Sessions are not thread-safe, so each poll opens its own session on
    the same bind/engine (same pool) and closes it before returning;
    no connection is held across the poll sleep.
    """
    session = sessionmaker(bind=bind)()
    try:
        job = get_job(session, job_id)
        if job is None:
            return None, None
        return job.status, job.result_json
    finally:
        session.close()


def _clear_result(bind, job_id: UUID) -> None:
    session = sessionmaker(bind=bind)()
    try:
        clear_result_json(session, job_id)
    finally:
        session.close()


def _expire_on_timeout(bind, job_id: UUID) -> None:
    session = sessionmaker(bind=bind)()
    try:
        expire_job_on_timeout(session, job_id)
    finally:
        session.close()


def _fallback() -> Dict[str, Any]:
    return {"reply": FALLBACK_REPLY, "draft": None, "bridge_fallback": True}


def build_visitor_context(db: Session, user_id: UUID) -> Dict[str, Any]:
    """Account/category names Muse may pick from (no identity, no balances)."""
    accounts = (
        db.query(Account.name)
        .filter(Account.user_id == user_id, Account.is_active.is_(True))
        .order_by(Account.name.asc())
        .all()
    )
    categories = (
        db.query(Category.name, Category.category_type)
        .filter(Category.user_id == user_id)
        .order_by(Category.name.asc())
        .all()
    )
    return {
        "accounts": [name for (name,) in accounts],
        "categories": [
            {
                "name": name,
                "type": cat_type.value if hasattr(cat_type, "value") else str(cat_type),
            }
            for name, cat_type in categories
        ],
    }


async def run_muse_bridge(
    db: Session,
    user_id: UUID,
    kind: str,
    text: str,
    media_bytes: Optional[bytes] = None,
    media_mime: Optional[str] = None,
) -> Dict[str, Any]:
    expire_stale_jobs(db)  # sweep on submit (enqueue sweeps again)
    payload: Dict[str, Any] = {
        "text": text,
        "context": build_visitor_context(db, user_id),
    }
    if media_bytes is not None:
        payload["media_b64"] = base64.b64encode(media_bytes).decode()
        payload["media_mime"] = media_mime
    try:
        job = enqueue_job(
            db,
            user_id=user_id,
            kind=kind,
            payload=payload,
            idempotency_key=uuid.uuid4().hex,
        )
    except (QueueFull, UserJobActive):
        return _fallback()

    bind = db.get_bind()
    job_id = job.id
    deadline = time.monotonic() + settings.BRIDGE_WAIT_SECONDS
    while True:
        # Sync DB poll runs in a worker thread with its own session so
        # the event loop is never blocked by the query.
        status, result_json = await asyncio.to_thread(
            _poll_job_snapshot, bind, job_id
        )
        # done with result_json still NULL = result won the atomic
        # transition and the draft is being created; keep waiting.
        if status == "done" and result_json is not None:
            try:
                result = json.loads(result_json or "{}")
            except (json.JSONDecodeError, TypeError):
                result = {}
            if not isinstance(result, dict):
                result = {}
            draft = result.get("draft") if isinstance(result.get("draft"), dict) else None
            raw_reply = result.get("reply")
            reply = (
                raw_reply[:4000]
                if isinstance(raw_reply, str) and raw_reply
                else (DEFAULT_DRAFT_REPLY if draft else "Selesai.")
            )
            raw_transcription = result.get("transcription")
            transcription = (
                raw_transcription[:4000]
                if isinstance(raw_transcription, str)
                else None
            )
            await asyncio.to_thread(_clear_result, bind, job_id)
            return {
                "reply": reply,
                "draft": draft,
                "transcription": transcription,
                "bridge_fallback": False,
            }
        if status in ("failed", "expired"):
            await asyncio.to_thread(_clear_result, bind, job_id)
            return _fallback()
        if time.monotonic() >= deadline:
            # Expire queued AND claimed: a late result then gets 409
            # instead of creating a hidden draft after the fallback.
            await asyncio.to_thread(_expire_on_timeout, bind, job_id)
            return _fallback()
        await asyncio.sleep(POLL_INTERVAL_SECONDS)
