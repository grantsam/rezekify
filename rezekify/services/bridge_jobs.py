"""Muse long-poll bridge job queue.

Up to MAX_ACTIVE_LISTENERS Muse rooms long-poll in parallel; the queue
holds at most BRIDGE_QUEUE_MAX queued+claimed jobs and one active job
per user. All invariants are enforced at the DB level so they hold
across uvicorn workers (WEB_CONCURRENCY=2), on SQLite and PostgreSQL
alike:

- one active job per user: partial unique index on ai_jobs(user_id)
  WHERE status IN ('queued', 'claimed');
- queue cap: enqueue UPDATEs the singleton bridge_state.lock_counter
  first (row lock on PostgreSQL, writer lock on SQLite), then checks
  the active count and inserts in the same transaction;
- listener cap: register_listener takes the same lock, then admits at
  most MAX_ACTIVE_LISTENERS distinct rooms. A room is identified by the
  ``room`` query code on GET /next (HMAC-signed with the query string);
  reconnecting with the same room supersedes that room's older poll
  (generation check) instead of taking a second slot. No room code
  means one shared anonymous slot. Slots are released when the poll
  returns and expire shortly after the wait window if it never does;
- claim/complete/fail/expire: conditional UPDATE ... WHERE status=...
  (plus live lease where relevant), rowcount decides the winner, so
  one job is claimed by exactly one room;
- room affinity: all hops of one visitor request share a chain_id.
  Claiming hop 1 binds the room to that chain (bridge_room_bindings,
  kept across the gap between hops); a bound room polling again may
  only claim its own chain's next hop (affinity_room = that room),
  never another user's job, and a free room may not steal a bound
  hop. The binding is released on final/timeout/failed/lease expiry.
  If the bound room dies between hops, the hop's affinity window
  lapses and any free room may take it (the chain rebinds); if it
  dies mid-hop, lease expiry requeues the hop affinity-free while
  the visitor deadline still lives. The anonymous legacy listener
  (no room code) keeps its single slot and may only claim unbound
  or anonymous-affinity jobs, never a named room's hop.

Payloads are cleared on done/failed/expired; result_json is cleared by
the runner after reading and by the sweep once it is over an hour old.
"""

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, cast
from uuid import UUID

from sqlalchemy import CursorResult, case, delete, insert, or_, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from rezekify.core.config import settings
from rezekify.db.models import (
    AiJob,
    BridgeListener,
    BridgeNonce,
    BridgeRoomBinding,
    BridgeState,
    utc_now,
)

ACTIVE_STATUSES = ("queued", "claimed")
TERMINAL_STATUSES = ("done", "failed", "expired")
RESULT_RETENTION = timedelta(hours=1)
# Parallel Muse rooms allowed to long-poll at once; matches the queue
# cap so every queued job can have a room waiting for it.
MAX_ACTIVE_LISTENERS = 5
# Slot key for a listener that sends no room code: exactly one such
# slot exists, and reconnects supersede the previous anonymous poll.
ANONYMOUS_ROOM = ""
# A claimed job may finish up to this long after the visitor deadline;
# the visitor timeout itself expires the job, so in practice a result
# after the visitor gave up is rejected with 409.
LEASE_DEADLINE_GRACE_SECONDS = 10


def wait_seconds_for_kind(kind: str) -> int:
    """Visitor wait budget per job kind: voice runs longer."""
    if kind == "voice":
        return settings.BRIDGE_VOICE_WAIT_SECONDS
    return settings.BRIDGE_WAIT_SECONDS
# How long a queued hop stays reserved for its bound room while the
# room re-installs its listener after posting the previous hop's
# result. Past this window the room is presumed dead and any free
# room may claim the hop (chain rebinds) instead of the visitor
# waiting out the full deadline. Capped at deadline + grace.
AFFINITY_WAIT_SECONDS = 30


class QueueFull(Exception):
    """Queued+claimed jobs already at BRIDGE_QUEUE_MAX."""


class UserJobActive(Exception):
    """User already has a queued/claimed job."""


class JobConflict(Exception):
    """Job is not claimed with a live lease (duplicate/late result)."""


class ListenerCapReached(Exception):
    """MAX_ACTIVE_LISTENERS distinct rooms already hold listener slots."""


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:  # SQLite returns naive
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _room_key(room: Optional[str]) -> str:
    """Canonical room key; no room code is the anonymous slot."""
    return (room or ANONYMOUS_ROOM).strip()[:64]


def _upsert_room_binding(
    db: Session, room_key: str, chain_id: Optional[str], expires_at: datetime
) -> None:
    """Create/refresh a room->chain binding inside the caller's txn.

    One atomic INSERT ... ON CONFLICT statement (SQLite/PostgreSQL):
    concurrent claims by different rooms must not interleave an
    update-then-insert (or savepoints) inside their claim
    transactions.
    """
    now = utc_now()
    values = {
        "room": room_key,
        "chain_id": chain_id,
        "expires_at": expires_at,
        "updated_at": now,
    }
    dialect = db.get_bind().dialect.name
    if dialect in ("sqlite", "postgresql"):
        if dialect == "sqlite":
            from sqlalchemy.dialects.sqlite import insert as dialect_insert
        else:
            from sqlalchemy.dialects.postgresql import insert as dialect_insert

        stmt = dialect_insert(BridgeRoomBinding).values(**values)
        stmt = stmt.on_conflict_do_update(
            index_elements=["room"],
            set_={
                "chain_id": chain_id,
                "expires_at": expires_at,
                "updated_at": now,
            },
        )
        db.execute(stmt)
        return
    result = cast(
        CursorResult,
        db.execute(
            update(BridgeRoomBinding)
            .where(BridgeRoomBinding.room == room_key)
            .values(chain_id=chain_id, expires_at=expires_at, updated_at=now)
        ),
    )
    if result.rowcount == 0:
        db.execute(insert(BridgeRoomBinding).values(**values))


def release_room_binding(
    db: Session, room: Optional[str], chain_id: Optional[str] = None
) -> bool:
    """Release a room's chain binding (final/timeout/failed); True if held.

    With ``chain_id`` given, only that chain's binding is released, so
    a late release for an old chain cannot unbind a room that has
    already moved on to a new request.
    """
    room_key = _room_key(room)
    db.rollback()
    condition = BridgeRoomBinding.room == room_key
    if chain_id is not None:
        condition = condition & (BridgeRoomBinding.chain_id == chain_id)
    result = cast(
        CursorResult, db.execute(delete(BridgeRoomBinding).where(condition))
    )
    db.commit()
    return (result.rowcount or 0) == 1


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


def register_listener(
    db: Session, room: Optional[str], ttl_seconds: float
) -> int:
    """Take (or retake) a listener slot for ``room``; return its generation.

    At most MAX_ACTIVE_LISTENERS distinct rooms hold slots at once; a
    further distinct room raises ListenerCapReached and the existing
    listeners are untouched. Reconnecting with a room that already
    holds a slot supersedes that room's older poll: the generation
    changes, so the older poll sees it is no longer current and
    returns superseded, without consuming a second slot. ``room=None``
    is the single anonymous slot. Expired slots are reaped first, so a
    room that died mid-poll frees its slot after its ttl.
    """
    room_key = _room_key(room)
    now = utc_now()
    expires_at = now + timedelta(seconds=max(1.0, ttl_seconds))
    db.rollback()
    _lock_bridge_state(db)  # serialize cap check + insert across workers
    db.execute(delete(BridgeListener).where(BridgeListener.expires_at <= now))
    existing = (
        db.query(BridgeListener.room)
        .filter(BridgeListener.room == room_key)
        .first()
    )
    if existing is None:
        active = db.query(BridgeListener.room).count()
        if active >= MAX_ACTIVE_LISTENERS:
            db.rollback()
            raise ListenerCapReached(
                f"{MAX_ACTIVE_LISTENERS} listener Muse sudah aktif."
            )
    db.execute(
        update(BridgeState)
        .where(BridgeState.id == 1)
        .values(listener_generation=BridgeState.listener_generation + 1)
    )
    generation = int(
        db.query(BridgeState.listener_generation)
        .filter(BridgeState.id == 1)
        .scalar()
        or 0
    )
    if existing is None:
        db.execute(
            insert(BridgeListener).values(
                room=room_key,
                generation=generation,
                expires_at=expires_at,
                updated_at=now,
            )
        )
    else:
        db.execute(
            update(BridgeListener)
            .where(BridgeListener.room == room_key)
            .values(
                generation=generation,
                expires_at=expires_at,
                updated_at=now,
            )
        )
    db.commit()
    return generation


def listener_is_current(db: Session, room: Optional[str], generation: int) -> bool:
    """True while ``generation`` is still the room's live listener slot."""
    room_key = _room_key(room)
    row = (
        db.query(BridgeListener.generation, BridgeListener.expires_at)
        .filter(BridgeListener.room == room_key)
        .first()
    )
    db.rollback()  # end read snapshot so the next poll sees fresh state
    if row is None or int(row[0]) != generation:
        return False
    expires_at = _as_utc(row[1])
    return expires_at is not None and expires_at > utc_now()


def release_listener(db: Session, room: Optional[str], generation: int) -> bool:
    """Free the room's slot when its poll returns; False if superseded.

    The generation condition means a superseded poll returning late
    cannot delete the slot its replacement now holds.
    """
    room_key = _room_key(room)
    db.rollback()
    result = cast(
        CursorResult,
        db.execute(
            delete(BridgeListener).where(
                BridgeListener.room == room_key,
                BridgeListener.generation == generation,
            )
        ),
    )
    db.commit()
    return (result.rowcount or 0) == 1


def expire_stale_jobs(db: Session) -> int:
    """Expire/requeue stale jobs and clean old results/nonces.

    Returns the expired count (requeues do not count). A claimed job
    past its lease whose visitor deadline still lives is requeued
    affinity-free: the room is presumed dead mid-chain, its binding
    is dropped, and any free room may claim the hop (the chain
    rebinds). A claimed job past lease and deadline, and queued jobs
    past their deadline (or, for legacy rows without deadline_at,
    past wait+30s), expire with payload cleared and binding dropped.
    Expired room bindings, result_json of terminal jobs older than
    an hour, and expired HMAC nonces are pruned in the same sweep.
    """
    now = utc_now()
    # Legacy rows without deadline_at: use the longest kind budget so
    # a queued voice job is never swept before its own deadline.
    queued_created_deadline = now - timedelta(
        seconds=max(settings.BRIDGE_WAIT_SECONDS, settings.BRIDGE_VOICE_WAIT_SECONDS) + 30
    )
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
    stale_listener = (
        db.query(BridgeListener.room)
        .filter(BridgeListener.expires_at <= now)
        .first()
    )
    stale_binding = (
        db.query(BridgeRoomBinding.room)
        .filter(BridgeRoomBinding.expires_at <= now)
        .first()
    )
    if not (
        stale_claimed
        or stale_queued
        or stale_result
        or stale_nonce
        or stale_listener
        or stale_binding
    ):
        db.rollback()
        return 0

    # Chains whose binding must drop with their job (requeue/expire).
    dead_chains = [
        row[0]
        for row in db.query(AiJob.chain_id)
        .filter(
            AiJob.chain_id.isnot(None),
            or_(
                (AiJob.status == "claimed") & (AiJob.lease_expires_at <= now),
                (AiJob.status == "queued")
                & or_(
                    AiJob.deadline_at <= now,
                    AiJob.created_at <= queued_created_deadline,
                ),
            ),
        )
        .all()
    ]

    db.rollback()  # UPDATEs first in the write transaction
    # Lease lapsed but deadline alive: requeue affinity-free so another
    # room can take the hop; the dead room's late result then finds
    # the job queued or claimed by the new room, never its own lease.
    db.execute(
        update(AiJob)
        .where(
            AiJob.status == "claimed",
            AiJob.lease_expires_at <= now,
            AiJob.deadline_at.isnot(None),
            AiJob.deadline_at > now,
        )
        .values(
            status="queued",
            lease_expires_at=None,
            claimed_by_room=None,
            affinity_room=None,
            affinity_expires_at=None,
            updated_at=now,
        )
    )
    expired = 0
    for condition in (
        (AiJob.status == "claimed")
        & (AiJob.lease_expires_at <= now)
        & or_(AiJob.deadline_at.is_(None), AiJob.deadline_at <= now),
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
    db.execute(delete(BridgeListener).where(BridgeListener.expires_at <= now))
    db.execute(delete(BridgeRoomBinding).where(BridgeRoomBinding.expires_at <= now))
    if dead_chains:
        db.execute(
            delete(BridgeRoomBinding).where(
                BridgeRoomBinding.chain_id.in_(dead_chains)
            )
        )
    db.commit()
    return expired


def enqueue_job(
    db: Session,
    *,
    user_id: UUID,
    kind: str,
    payload: Dict[str, Any],
    idempotency_key: str,
    deadline_at: Optional[datetime] = None,
    chain_id: Optional[str] = None,
    affinity_room: Optional[str] = None,
) -> AiJob:
    """Enqueue one job; ``deadline_at`` carries the visitor request's
    total wait deadline across ReAct hops (default: now + wait budget),
    so hop 2/3 do not each get a fresh BRIDGE_WAIT_SECONDS.

    ``chain_id`` ties the hops of one visitor request together (a
    fresh chain is started when omitted). ``affinity_room`` marks a
    hop reserved for the room that claimed hop 1 (empty string = the
    anonymous legacy room); the reservation lapses after
    AFFINITY_WAIT_SECONDS so a dead room cannot strand the hop, and
    the room's binding is refreshed for the same window. ``None``
    means an unbound new job any free room may claim.
    """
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
    effective_deadline = deadline_at or now + timedelta(
        seconds=wait_seconds_for_kind(kind)
    )
    effective_chain = chain_id or uuid.uuid4().hex
    affinity_key = None if affinity_room is None else _room_key(affinity_room)
    affinity_expires = None
    if affinity_key is not None:
        affinity_expires = min(
            now + timedelta(seconds=AFFINITY_WAIT_SECONDS),
            effective_deadline + timedelta(seconds=LEASE_DEADLINE_GRACE_SECONDS),
        )
        # Keep the bound room bound while its hop waits to be claimed.
        _upsert_room_binding(db, affinity_key, effective_chain, affinity_expires)
    job = AiJob(
        user_id=user_id,
        kind=kind,
        payload_json=json.dumps(payload),
        idempotency_key=idempotency_key,
        status="queued",
        deadline_at=effective_deadline,
        chain_id=effective_chain,
        affinity_room=affinity_key,
        affinity_expires_at=affinity_expires,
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


def claim_next_job(
    db: Session,
    lease_seconds: Optional[int] = None,
    room: Optional[str] = None,
) -> Optional[AiJob]:
    """Atomically claim the oldest job this room may take; None if none.

    Room affinity (see module docstring): a room bound to a chain may
    only claim that chain's next hop; a free named room may claim an
    unbound new job or a hop whose affinity window lapsed (dead
    room), never a hop still reserved for another room. ``room=None``
    is the anonymous legacy listener: one slot, and it may only claim
    unbound or anonymous-affinity jobs, never a named room's hop.
    Claiming binds the room to the job's chain until the chain ends.

    The lease is capped at deadline_at + grace so a job claimed near
    the visitor deadline cannot outlive it by much.
    """
    lease = settings.BRIDGE_LEASE_SECONDS if lease_seconds is None else lease_seconds
    legacy = room is None
    room_key = _room_key(room)
    expire_stale_jobs(db)
    while True:
        now = utc_now()
        bound_chain: Optional[str] = None
        is_bound = False
        if not legacy:
            binding = (
                db.query(BridgeRoomBinding.chain_id, BridgeRoomBinding.expires_at)
                .filter(BridgeRoomBinding.room == room_key)
                .first()
            )
            if binding is not None:
                expires_at = _as_utc(binding[1])
                if expires_at is not None and expires_at > now:
                    is_bound = True
                    bound_chain = binding[0]
        if is_bound:
            # Only this chain's next hop, reserved for this room.
            eligibility = AiJob.affinity_room == room_key
            if bound_chain is not None:
                eligibility = eligibility & (AiJob.chain_id == bound_chain)
        elif legacy:
            eligibility = or_(
                AiJob.affinity_room.is_(None),
                AiJob.affinity_room == ANONYMOUS_ROOM,
            )
        else:
            eligibility = or_(
                AiJob.affinity_room.is_(None),
                AiJob.affinity_expires_at <= now,
            )
        candidate = (
            db.query(AiJob.id, AiJob.deadline_at, AiJob.chain_id, AiJob.kind)
            .filter(
                AiJob.status == "queued",
                eligibility,
                or_(
                    AiJob.deadline_at.is_(None),
                    AiJob.deadline_at
                    > now - timedelta(seconds=LEASE_DEADLINE_GRACE_SECONDS),
                ),
            )
            .order_by(
                # Own reserved hop first, then oldest queued.
                case((AiJob.affinity_room == room_key, 0), else_=1).asc(),
                AiJob.created_at.asc(),
                AiJob.id.asc(),
            )
            .first()
        )
        if candidate is None:
            db.rollback()
            return None
        candidate_id, deadline_at, chain_id, candidate_kind = candidate
        # A voice job claimed at t=0 must hold its lease past the
        # voice deadline; the plain lease (120s) would lapse first
        # and the room's result would land after lease expiry (409).
        effective_lease = lease
        if candidate_kind == "voice":
            effective_lease = max(
                lease,
                settings.BRIDGE_VOICE_WAIT_SECONDS + LEASE_DEADLINE_GRACE_SECONDS,
            )
        lease_expires = now + timedelta(seconds=effective_lease)
        deadline_utc = _as_utc(deadline_at)
        if deadline_utc is not None:
            lease_expires = min(
                lease_expires,
                deadline_utc + timedelta(seconds=LEASE_DEADLINE_GRACE_SECONDS),
            )
        binding_expires = lease_expires
        if deadline_utc is not None:
            binding_expires = min(
                binding_expires,
                deadline_utc + timedelta(seconds=LEASE_DEADLINE_GRACE_SECONDS),
            )
        db.rollback()  # conditional UPDATE first in the write transaction
        # The eligibility predicate is repeated in the UPDATE so the
        # claim stays atomic against a concurrent claim/rebind: the
        # rowcount decides the single winner.
        result = cast(
            CursorResult,
            db.execute(
                update(AiJob)
                .where(
                    AiJob.id == candidate_id,
                    AiJob.status == "queued",
                    eligibility,
                )
                .values(
                    status="claimed",
                    lease_expires_at=lease_expires,
                    claimed_by_room=room_key,
                    affinity_room=room_key,
                    affinity_expires_at=lease_expires,
                    updated_at=utc_now(),
                )
            ),
        )
        if result.rowcount == 1:
            _upsert_room_binding(db, room_key, chain_id, binding_expires)
            db.commit()
            return get_job(db, candidate_id)
        db.rollback()  # lost the race; try the next queued job


def job_is_claimed_live(job: Optional[AiJob]) -> bool:
    """True when job is claimed and its lease has not expired."""
    if job is None or job.status != "claimed":
        return False
    lease = _as_utc(job.lease_expires_at)
    return lease is not None and lease > utc_now()


def _delete_binding_for_job(db: Session, job_id: UUID) -> None:
    """Drop the room binding of a job's chain, inside the caller's txn.

    Matched on chain_id so a binding the room has since taken for a
    new chain is never deleted by an old chain ending late.
    """
    row = (
        db.query(AiJob.chain_id).filter(AiJob.id == job_id).first()
    )
    if row is not None and row[0] is not None:
        db.execute(
            delete(BridgeRoomBinding).where(BridgeRoomBinding.chain_id == row[0])
        )


def _transition_claimed_live(
    db: Session,
    job_id: UUID,
    values: Dict[str, Any],
    *,
    release_binding: bool = False,
) -> bool:
    """Atomic claimed(+live lease) -> values transition; True for winner.

    ``release_binding`` drops the room's chain binding in the same
    transaction (failed ends the chain; done keeps it, because the
    next hop may still be enqueued for the same room).
    """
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
        if release_binding:
            _delete_binding_for_job(db, job_id)
        db.commit()
        return True
    db.rollback()
    return False


def expire_job_on_timeout(db: Session, job_id: UUID) -> bool:
    """Expire a queued or claimed job (visitor timeout), atomically.

    A result arriving afterwards finds status=expired and gets 409, so
    no hidden draft is created after the visitor already fell back.
    The chain is dead, so the room binding is released with it.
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
        _delete_binding_for_job(db, job_id)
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
        release_binding=True,
    ):
        raise JobConflict("Job tidak sedang diklaim atau lease sudah habis.")
    job = get_job(db, job_id)
    assert job is not None
    return job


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
