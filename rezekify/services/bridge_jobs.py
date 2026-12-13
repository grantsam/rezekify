"""Muse long-poll bridge job queue.

One job runs at a time (single listener); the queue holds at most
BRIDGE_QUEUE_MAX queued+claimed jobs and one active job per user.
All invariants are enforced at the DB level so they hold across
uvicorn workers (WEB_CONCURRENCY=2), on SQLite and PostgreSQL alike:

- one active job per user: partial unique index on ai_jobs(user_id)
  WHERE status IN ('queued', 'claimed');
- queue cap: enqueue UPDATEs the singleton bridge_state.lock_counter
  first (row lock on PostgreSQL, writer lock on SQLite), then checks
  the active count and inserts in the same transaction;
- listener supersede: bridge_state.listener_generation, bumped by
  every GET /next and polled by the older long-poll;
- claim/complete/fail/expire: conditional UPDATE ... WHERE status=...
  (plus live lease where relevant), rowcount decides the winner.

Payloads are cleared on done/failed/expired; result_json is cleared by
the visitor after reading and by the sweep once it is over an hour old.
"""

import json
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, cast
from uuid import UUID

from sqlalchemy import CursorResult, delete, insert, or_, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from rezekify.core.config import settings
from rezekify.db.models import AiJob, BridgeNonce, BridgeState, utc_now

ACTIVE_STATUSES = ("queued", "claimed")
TERMINAL_STATUSES = ("done", "failed", "expired")
RESULT_RETENTION = timedelta(hours=1)
# A claimed job may finish up to this long after the visitor deadline;
# the visitor timeout itself expires the job, so in practice a result
# after the visitor gave up is rejected with 409.
LEASE_DEADLINE_GRACE_SECONDS = 10


class QueueFull(Exception):
    """Queued+claimed jobs already at BRIDGE_QUEUE_MAX."""


class UserJobActive(Exception):
    """User already has a queued/claimed job."""


class JobConflict(Exception):
    """Job is not claimed with a live lease (duplicate/late result)."""


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:  # SQLite returns naive
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _ensure_bridge_state(db: Session) -> None:
    """Insert the singleton bridge_state row if missing (same transaction).

    The caller must already hold a write transaction (an UPDATE ran
    first) or accept the savepoint dance below; a concurrent insert by
    another worker surfaces as IntegrityError on the savepoint and is
    absorbed.
    """
    try:
        with db.begin_nested():
            db.execute(
                insert(BridgeState).values(
                    id=1, listener_generation=0, lock_counter=0
                )
            )
    except IntegrityError:
        pass


def _lock_bridge_state(db: Session) -> None:
    """Serialize queue writers: UPDATE the singleton row first.

    Must be the first statement of the transaction so SQLite takes the
    writer lock before any read snapshot exists.
    """
    result = cast(
        CursorResult,
        db.execute(
            update(BridgeState)
            .where(BridgeState.id == 1)
            .values(lock_counter=BridgeState.lock_counter + 1)
        ),
    )
    if result.rowcount == 0:
        _ensure_bridge_state(db)
        db.execute(
            update(BridgeState)
            .where(BridgeState.id == 1)
            .values(lock_counter=BridgeState.lock_counter + 1)
        )


def next_listener_generation(db: Session) -> int:
    """Atomically bump and return the listener generation (supersede)."""
    db.rollback()
    result = cast(
        CursorResult,
        db.execute(
            update(BridgeState)
            .where(BridgeState.id == 1)
            .values(listener_generation=BridgeState.listener_generation + 1)
        ),
    )
    if result.rowcount == 0:
        _ensure_bridge_state(db)
        db.execute(
            update(BridgeState)
            .where(BridgeState.id == 1)
            .values(listener_generation=BridgeState.listener_generation + 1)
        )
    generation = (
        db.query(BridgeState.listener_generation)
        .filter(BridgeState.id == 1)
        .scalar()
    )
    db.commit()
    return int(generation or 0)


def current_listener_generation(db: Session) -> int:
    generation = (
        db.query(BridgeState.listener_generation)
        .filter(BridgeState.id == 1)
        .scalar()
    )
    db.rollback()  # end read snapshot so the next poll sees fresh state
    return int(generation or 0)


def expire_stale_jobs(db: Session) -> int:
    """Expire stale jobs and clean old results/nonces. Returns expired count.

    Claimed jobs past lease and queued jobs past their visitor deadline
    (or, for legacy rows without deadline_at, past wait+30s) expire with
    payload cleared. result_json of terminal jobs older than an hour
    and expired HMAC nonces are pruned in the same sweep.
    """
    now = utc_now()
    queued_created_deadline = now - timedelta(seconds=settings.BRIDGE_WAIT_SECONDS + 30)
    result_cutoff = now - RESULT_RETENTION

    stale_claimed = (
        db.query(AiJob.id)
        .filter(AiJob.status == "claimed", AiJob.lease_expires_at <= now)
        .first()
    )
    stale_queued = (
        db.query(AiJob.id)
        .filter(
            AiJob.status == "queued",
            or_(
                AiJob.deadline_at <= now,
                AiJob.created_at <= queued_created_deadline,
            ),
        )
        .first()
    )
    stale_result = (
        db.query(AiJob.id)
        .filter(
            AiJob.status.in_(TERMINAL_STATUSES),
            AiJob.result_json.isnot(None),
            AiJob.updated_at <= result_cutoff,
        )
        .first()
    )
    stale_nonce = (
        db.query(BridgeNonce.nonce).filter(BridgeNonce.expires_at <= now).first()
    )
    if not (stale_claimed or stale_queued or stale_result or stale_nonce):
        db.rollback()
        return 0

    db.rollback()  # UPDATEs first in the write transaction
    expired = 0
    for condition in (
        (AiJob.status == "claimed") & (AiJob.lease_expires_at <= now),
        (AiJob.status == "queued")
        & or_(
            AiJob.deadline_at <= now,
            AiJob.created_at <= queued_created_deadline,
        ),
    ):
        result = cast(
            CursorResult,
            db.execute(
                update(AiJob)
                .where(condition)
                .values(status="expired", payload_json=None, updated_at=now)
            ),
        )
        expired += result.rowcount or 0
    db.execute(
        update(AiJob)
        .where(
            AiJob.status.in_(TERMINAL_STATUSES),
            AiJob.result_json.isnot(None),
            AiJob.updated_at <= result_cutoff,
        )
        .values(result_json=None, updated_at=now)
    )
    db.execute(delete(BridgeNonce).where(BridgeNonce.expires_at <= now))
    db.commit()
    return expired


def enqueue_job(
    db: Session,
    *,
    user_id: UUID,
    kind: str,
    payload: Dict[str, Any],
    idempotency_key: str,
) -> AiJob:
    expire_stale_jobs(db)
    now = utc_now()
    db.rollback()
    _lock_bridge_state(db)
    existing = (
        db.query(AiJob)
        .filter(AiJob.idempotency_key == idempotency_key)
        .populate_existing()
        .first()
    )
    if existing is not None:
        db.commit()
        return existing
    active = db.query(AiJob.id).filter(AiJob.status.in_(ACTIVE_STATUSES))
    if active.filter(AiJob.user_id == user_id).first() is not None:
        db.rollback()
        raise UserJobActive("Pengguna masih memiliki job Muse yang aktif.")
    if active.count() >= settings.BRIDGE_QUEUE_MAX:
        db.rollback()
        raise QueueFull("Antrean Muse penuh.")
    job = AiJob(
        user_id=user_id,
        kind=kind,
        payload_json=json.dumps(payload),
        idempotency_key=idempotency_key,
        status="queued",
        deadline_at=now + timedelta(seconds=settings.BRIDGE_WAIT_SECONDS),
        created_at=now,
        updated_at=now,
    )
    db.add(job)
    try:
        db.commit()
    except IntegrityError:
        # Partial unique index (one active per user) or idempotency race.
        db.rollback()
        existing = (
            db.query(AiJob)
            .filter(AiJob.idempotency_key == idempotency_key)
            .populate_existing()
            .first()
        )
        if existing is not None:
            db.rollback()
            return existing
        db.rollback()
        raise UserJobActive("Pengguna masih memiliki job Muse yang aktif.")
    db.refresh(job)
    return job


def claim_next_job(db: Session, lease_seconds: Optional[int] = None) -> Optional[AiJob]:
    """Atomically claim the oldest queued job; None when queue is empty.

    The lease is capped at deadline_at + grace so a job claimed near
    the visitor deadline cannot outlive it by much.
    """
    lease = settings.BRIDGE_LEASE_SECONDS if lease_seconds is None else lease_seconds
    expire_stale_jobs(db)
    while True:
        now = utc_now()
        candidate = (
            db.query(AiJob.id, AiJob.deadline_at)
            .filter(
                AiJob.status == "queued",
                or_(
                    AiJob.deadline_at.is_(None),
                    AiJob.deadline_at
                    > now - timedelta(seconds=LEASE_DEADLINE_GRACE_SECONDS),
                ),
            )
            .order_by(AiJob.created_at.asc(), AiJob.id.asc())
            .first()
        )
        if candidate is None:
            db.rollback()
            return None
        candidate_id, deadline_at = candidate
        lease_expires = now + timedelta(seconds=lease)
        deadline_utc = _as_utc(deadline_at)
        if deadline_utc is not None:
            lease_expires = min(
                lease_expires,
                deadline_utc + timedelta(seconds=LEASE_DEADLINE_GRACE_SECONDS),
            )
        db.rollback()  # conditional UPDATE first in the write transaction
        result = cast(
            CursorResult,
            db.execute(
                update(AiJob)
                .where(AiJob.id == candidate_id, AiJob.status == "queued")
                .values(
                    status="claimed",
                    lease_expires_at=lease_expires,
                    updated_at=utc_now(),
                )
            ),
        )
        if result.rowcount == 1:
            db.commit()
            return get_job(db, candidate_id)
        db.rollback()  # lost the race; try the next queued job


def job_is_claimed_live(job: Optional[AiJob]) -> bool:
    """True when job is claimed and its lease has not expired."""
    if job is None or job.status != "claimed":
        return False
    lease = _as_utc(job.lease_expires_at)
    return lease is not None and lease > utc_now()


def _transition_claimed_live(
    db: Session, job_id: UUID, values: Dict[str, Any]
) -> bool:
    """Atomic claimed(+live lease) -> values transition; True for winner."""
    db.rollback()
    result = cast(
        CursorResult,
        db.execute(
            update(AiJob)
            .where(
                AiJob.id == job_id,
                AiJob.status == "claimed",
                AiJob.lease_expires_at > utc_now(),
            )
            .values(updated_at=utc_now(), **values)
        ),
    )
    if result.rowcount == 1:
        db.commit()
        return True
    db.rollback()
    return False


def expire_job_on_timeout(db: Session, job_id: UUID) -> bool:
    """Expire a queued or claimed job (visitor timeout), atomically.

    A result arriving afterwards finds status=expired and gets 409, so
    no hidden draft is created after the visitor already fell back.
    """
    db.rollback()
    result = cast(
        CursorResult,
        db.execute(
            update(AiJob)
            .where(AiJob.id == job_id, AiJob.status.in_(ACTIVE_STATUSES))
            .values(status="expired", payload_json=None, updated_at=utc_now())
        ),
    )
    if result.rowcount == 1:
        db.commit()
        return True
    db.rollback()
    return False


# Backwards-compatible alias (older name only expired queued jobs).
expire_job_if_queued = expire_job_on_timeout


def complete_job(db: Session, job_id: UUID, result: Dict[str, Any]) -> AiJob:
    if not _transition_claimed_live(
        db,
        job_id,
        {
            "status": "done",
            "result_json": json.dumps(result, default=str),
            "payload_json": None,
        },
    ):
        raise JobConflict("Job tidak sedang diklaim atau lease sudah habis.")
    job = get_job(db, job_id)
    assert job is not None
    return job


def fail_job(db: Session, job_id: UUID, reason: str) -> AiJob:
    if not _transition_claimed_live(
        db,
        job_id,
        {
            "status": "failed",
            "result_json": json.dumps({"status": "failed", "reason": reason}),
            "payload_json": None,
        },
    ):
        raise JobConflict("Job tidak sedang diklaim atau lease sudah habis.")
    job = get_job(db, job_id)
    assert job is not None
    return job


def claim_result_win(db: Session, job_id: UUID) -> bool:
    """Atomically move claimed -> done before creating any draft.

    Only the winner of concurrent duplicate results proceeds to
    create_draft; the loser gets False (-> 409) and creates nothing.
    result_json stays NULL until finish_won_result, which the visitor
    treats as still-in-progress.
    """
    return _transition_claimed_live(
        db, job_id, {"status": "done", "payload_json": None, "result_json": None}
    )


def finish_won_result(
    db: Session, job_id: UUID, draft_id: UUID, result: Dict[str, Any]
) -> bool:
    """Attach draft_id + result_json to a job won via claim_result_win."""
    db.rollback()
    result_row = cast(
        CursorResult,
        db.execute(
            update(AiJob)
            .where(
                AiJob.id == job_id,
                AiJob.status == "done",
                AiJob.result_json.is_(None),
            )
            .values(
                draft_id=draft_id,
                result_json=json.dumps(result, default=str),
                updated_at=utc_now(),
            )
        ),
    )
    if result_row.rowcount == 1:
        db.commit()
        return True
    db.rollback()
    return False


def fail_won_result(db: Session, job_id: UUID, reason: str) -> bool:
    """Move a won-but-invalid result (done, no result_json) to failed."""
    db.rollback()
    result = cast(
        CursorResult,
        db.execute(
            update(AiJob)
            .where(
                AiJob.id == job_id,
                AiJob.status == "done",
                AiJob.result_json.is_(None),
            )
            .values(
                status="failed",
                payload_json=None,
                result_json=json.dumps({"status": "failed", "reason": reason}),
                updated_at=utc_now(),
            )
        ),
    )
    if result.rowcount == 1:
        db.commit()
        return True
    db.rollback()
    return False


def clear_result_json(db: Session, job_id: UUID) -> None:
    """Clear result_json after the visitor read it (terminal jobs only)."""
    db.rollback()
    db.execute(
        update(AiJob)
        .where(AiJob.id == job_id, AiJob.status.in_(TERMINAL_STATUSES))
        .values(result_json=None, updated_at=utc_now())
    )
    db.commit()


def get_job(db: Session, job_id: UUID) -> Optional[AiJob]:
    job = (
        db.query(AiJob)
        .filter(AiJob.id == job_id)
        .populate_existing()
        .first()
    )
    # End the read snapshot so pollers on another worker/connection see
    # fresh state next time; attribute access reloads on demand.
    db.rollback()
    return job
