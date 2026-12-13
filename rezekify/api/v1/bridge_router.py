"""Muse long-poll bridge endpoints (exhibition mode only).

Muse rooms hold GET /next; a visitor request's job claims one of those
hanging connections. The job payload is protocol v2: exactly what a
normal shared model would receive (backend-built system_prompt,
history/message/observation text, signed media URL), with no visitor
identity. Results come back via POST /jobs/{id}/result as the raw
model protocol ({"status": "done", "raw": "<JSON tool_call/
final_response or extraction>"}); the orchestrator parses it and
executes tools/drafts server-side, so this router never creates
drafts or touches the ledger. ``failed`` is only for genuine
transport failure. Media (receipt/voice) is fetched through a
short-lived signed URL and only while the job is claimed with a live
lease.

Listener cap: at most MAX_ACTIVE_LISTENERS distinct rooms long-poll
at once. A room identifies itself with the optional ``room`` query
code (e.g. /next?wait=55&room=Pameran-7F3A), which is covered by the
HMAC signature over the query string. Reconnecting with the same room
supersedes that room's older poll instead of taking a second slot; no
room code is one shared anonymous slot. A further distinct room is
rejected with 429 and the active listeners are untouched.

Room affinity: claiming hop 1 of a visitor request binds the room to
that chain; its next poll may only claim the chain's next hop, never
another user's job, until the chain ends (final/timeout/failed/lease
expiry). A free room may not steal a hop reserved for a bound room.
"""

import asyncio
import base64
import hashlib
import hmac
import json
import re
import time
from datetime import timezone
from typing import Any, Dict, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from sqlalchemy.orm import Session, sessionmaker

from rezekify.api.deps import get_db
from rezekify.core.bridge_auth import bridge_enabled, bridge_secret, require_bridge_hmac
from rezekify.core.config import settings
from rezekify.core.rate_limit import RateLimiter
from rezekify.services.bridge_jobs import (
    ListenerCapReached,
    JobConflict,
    claim_next_job,
    complete_job,
    expire_stale_jobs,
    fail_job,
    get_job,
    job_is_claimed_live,
    listener_is_current,
    register_listener,
    release_listener,
)
from rezekify.services.bridge_visitor import raw_protocol_is_valid

bridge_router = APIRouter()

# Rate limiting (in-memory, per worker; WEB_CONCURRENCY=2 doubles the
# effective ceiling, still far below flood levels):
# - Failed-auth traffic counts against a per-IP bucket (60/min). Only
#   failures count, so an anonymous flood from the same egress IP/NAT as
#   the legitimate listeners cannot lock them out; listener IPs are not
#   fixed, so no allowlist is possible.
# - Validly signed traffic (next/result/media) counts against one global
#   bucket (120/min): at most 5 rooms long-poll (reconnect every ~55s
#   when idle, per hop when busy) and add at most a media fetch + result
#   post per job, so legit use stays below the cap, while a runaway or
#   compromised-secret client is throttled.
bridge_anon_limiter = RateLimiter(max_requests=60, window_seconds=60)
bridge_auth_limiter = RateLimiter(max_requests=120, window_seconds=60)


def _raise_if_rate_limited(retry_after: int) -> None:
    if retry_after > 0:
        raise HTTPException(
            status_code=429,
            detail=f"Batas permintaan tercapai. Silakan coba lagi dalam {retry_after} detik.",
            headers={"Retry-After": str(retry_after)},
        )


def _check_anon_rate_limit(request: Request) -> None:
    host = request.client.host if request.client else "unknown"
    _raise_if_rate_limited(bridge_anon_limiter.check_key(f"bridge-anon:{host}"))


def _check_auth_rate_limit() -> None:
    _raise_if_rate_limited(bridge_auth_limiter.check_key("bridge:authenticated"))


async def require_bridge_hmac_rate_limited(
    request: Request, db: Session = Depends(get_db)
) -> None:
    """HMAC auth plus rate limits; failures count per-IP, successes global."""
    try:
        await require_bridge_hmac(request, db)
    except HTTPException:
        _check_anon_rate_limit(request)
        raise
    _check_auth_rate_limit()


MEDIA_URL_TTL_SECONDS = 180
MAX_WAIT_SECONDS = 55.0
POLL_INTERVAL_SECONDS = 0.5
# Slot outlives the wait window by this grace so a poll that is still
# returning cannot lose its slot mid-flight; release on return is the
# normal path, expiry only reaps listeners that died silently.
LISTENER_SLOT_GRACE_SECONDS = 10.0

MAX_REASON_CHARS = 200
_ROOM_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _media_signature(job_id: UUID, exp: int) -> str:
    secret = bridge_secret()
    return hmac.new(
        secret.encode(), f"media.{job_id}.{exp}".encode(), hashlib.sha256
    ).hexdigest()


def _job_payload(job) -> Dict[str, Any]:
    """Protocol v2 job payload; media bytes stay behind the signed URL."""
    try:
        payload = json.loads(job.payload_json) if job.payload_json else {}
    except (json.JSONDecodeError, TypeError):
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    lease = job.lease_expires_at
    if lease is not None and lease.tzinfo is None:
        lease = lease.replace(tzinfo=timezone.utc)
    result: Dict[str, Any] = {
        "job_id": str(job.id),
        "kind": job.kind,
        "system_prompt": payload.get("system_prompt") or "",
        "text": payload.get("text") or "",
        "lease_expires_at": lease.isoformat() if lease else None,
    }
    if payload.get("media_b64"):
        exp = int(time.time()) + MEDIA_URL_TTL_SECONDS
        result["media_url"] = (
            f"/api/v1/bridge/jobs/{job.id}/media?exp={exp}"
            f"&sig={_media_signature(job.id, exp)}"
        )
        result["media_mime"] = payload.get("media_mime")
    return result


def _register_listener(bind, room: Optional[str], ttl_seconds: float) -> int:
    """Register a listener slot on a fresh session; safe in a thread."""
    session = sessionmaker(bind=bind)()
    try:
        return register_listener(session, room, ttl_seconds)
    finally:
        session.close()


def _release_listener(bind, room: Optional[str], generation: int) -> None:
    session = sessionmaker(bind=bind)()
    try:
        release_listener(session, room, generation)
    finally:
        session.close()


def _poll_next_once(bind, room: Optional[str], generation: int):
    """One supersede-check + atomic claim on a fresh session (thread-safe).

    Returns ("superseded", None), ("job", payload), or ("empty", None).
    The session is closed before returning, so no pool connection is
    held across the poll sleep; claim semantics are unchanged (one job
    is claimed by exactly one room).
    """
    session = sessionmaker(bind=bind)()
    try:
        if not listener_is_current(session, room, generation):
            return "superseded", None
        job = claim_next_job(
            session, lease_seconds=settings.BRIDGE_LEASE_SECONDS, room=room
        )
        if job is not None:
            return "job", _job_payload(job)
        return "empty", None
    finally:
        session.close()


@bridge_router.get(
    "/next", dependencies=[Depends(require_bridge_hmac_rate_limited)]
)
async def bridge_next(
    wait: float = Query(55.0),
    room: Optional[str] = Query(None),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """Long-poll for the next job; claims it atomically when one arrives.

    ``room`` identifies the Muse room holding this poll (see module
    docstring for the cap/supersede/affinity rules): a room bound to
    a request chain only receives that chain's next hop, a free room
    receives a new job. DB work runs via asyncio.to_thread with a
    fresh session per poll so the event loop is never blocked by
    sync queries. The slot is released when the poll returns (job
    claimed, empty, or superseded), so a room that finished a
    request frees its slot for the next room immediately; a room
    reconnecting for the next ReAct hop re-registers and may briefly
    see 429 if other rooms took the slots meanwhile, in which case
    it should retry with backoff (its hop stays reserved for it
    during the affinity window).
    """
    if room is not None and not _ROOM_RE.match(room):
        raise HTTPException(status_code=422, detail="Kode room tidak valid.")
    wait_seconds = max(0.0, min(wait, MAX_WAIT_SECONDS))
    bind = db.get_bind()
    try:
        generation = await asyncio.to_thread(
            _register_listener,
            bind,
            room,
            wait_seconds + LISTENER_SLOT_GRACE_SECONDS,
        )
    except ListenerCapReached:
        raise HTTPException(
            status_code=429,
            detail="Listener Muse sudah mencapai batas maksimum.",
            headers={"Retry-After": "5"},
        )
    try:
        deadline = time.monotonic() + wait_seconds
        while True:
            outcome, payload = await asyncio.to_thread(
                _poll_next_once, bind, room, generation
            )
            if outcome == "superseded":
                return {"job": None, "superseded": True}
            if outcome == "job":
                return {"job": payload}
            if time.monotonic() >= deadline:
                return {"job": None}
            await asyncio.sleep(POLL_INTERVAL_SECONDS)
    finally:
        # Generation-checked: a superseded poll cannot free the slot
        # its replacement holds. Best-effort; expiry reaps leftovers.
        try:
            await asyncio.to_thread(_release_listener, bind, room, generation)
        except Exception:
            pass


@bridge_router.get("/jobs/{job_id}/media")
def bridge_media(
    job_id: str,
    request: Request,
    exp: int = Query(...),
    sig: str = Query(...),
    db: Session = Depends(get_db),
) -> Response:
    """Serve job media bytes while claimed with a live lease.

    The signed, expiring URL is the credential, but it stops working
    as soon as the job leaves claimed/live-lease state.
    """
    if not bridge_enabled():
        _check_anon_rate_limit(request)
        raise HTTPException(status_code=404, detail="Not Found")
    try:
        parsed_id = UUID(job_id)
    except (ValueError, TypeError):
        _check_anon_rate_limit(request)
        raise HTTPException(status_code=404, detail="Not Found")
    expected = _media_signature(parsed_id, exp)
    if (
        exp < int(time.time())
        or not re.fullmatch(r"[0-9a-f]{64}", sig or "")
        or not hmac.compare_digest(sig, expected)
    ):
        _check_anon_rate_limit(request)
        raise HTTPException(status_code=403, detail="Forbidden")
    _check_auth_rate_limit()
    expire_stale_jobs(db)
    job = get_job(db, parsed_id)
    if job is None or not job_is_claimed_live(job) or not job.payload_json:
        raise HTTPException(status_code=404, detail="Not Found")
    try:
        payload = json.loads(job.payload_json)
        media = base64.b64decode(payload["media_b64"], validate=True)
    except (json.JSONDecodeError, TypeError, KeyError, ValueError):
        raise HTTPException(status_code=404, detail="Not Found")
    return Response(
        content=media,
        media_type=payload.get("media_mime") or "application/octet-stream",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": 'attachment; filename="bridge-media"',
        },
    )


class _ResultInvalid(Exception):
    """Malformed result payload; job is failed and 422 returned."""


def _validate_result_body(body: Any) -> Dict[str, Any]:
    """Strict v2 schema check; raises _ResultInvalid on anything malformed.

    done requires ``raw``: a size-bounded string holding one JSON
    object (ReAct tool_call/final_response or extraction). failed is
    only genuine transport failure and carries a short reason.
    """
    if not isinstance(body, dict) or body.get("status") not in ("done", "failed"):
        raise _ResultInvalid("status")
    if body["status"] == "failed":
        reason = body.get("reason")
        if reason is not None and (
            not isinstance(reason, str) or len(reason) > MAX_REASON_CHARS
        ):
            raise _ResultInvalid("reason")
        return {"status": "failed", "reason": reason}
    raw = body.get("raw")
    if not raw_protocol_is_valid(raw):
        raise _ResultInvalid("raw")
    return {"status": "done", "raw": raw}


def _fail_invalid(db: Session, job_id: UUID) -> None:
    """Fail a claimed job after a malformed result; 409 if already lost."""
    try:
        fail_job(db, job_id, "validation")
    except JobConflict:
        raise HTTPException(status_code=409, detail="Job tidak sedang diklaim.")


@bridge_router.post(
    "/jobs/{job_id}/result",
    dependencies=[Depends(require_bridge_hmac_rate_limited)],
)
async def bridge_result(
    job_id: str,
    request: Request,
    room: Optional[str] = Query(None),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """Accept a Muse raw-protocol result for the orchestrator to parse.

    No draft or ledger write happens here: the atomic claimed->done
    transition stores the raw result, and the waiting orchestrator
    executes tools with the job owner's user_id. A duplicate/late
    result loses the transition and gets 409. ``room`` is optional
    for legacy listeners; when sent (HMAC-signed in the query), it
    must match the room that claimed the job, so a room whose lease
    lapsed and whose hop was reclaimed by another room cannot
    complete that hop late.
    """
    if room is not None and not _ROOM_RE.match(room):
        raise HTTPException(status_code=422, detail="Kode room tidak valid.")
    try:
        parsed_id = UUID(job_id)
    except (ValueError, TypeError):
        raise HTTPException(status_code=404, detail="Not Found")
    expire_stale_jobs(db)
    job = get_job(db, parsed_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Not Found")
    if not job_is_claimed_live(job):
        raise HTTPException(status_code=409, detail="Job tidak sedang diklaim.")
    if room is not None and job.claimed_by_room not in (None, "", room):
        raise HTTPException(status_code=409, detail="Job diklaim room lain.")
    db.rollback()

    try:
        raw_body = await request.json()
    except Exception:
        _fail_invalid(db, parsed_id)
        raise HTTPException(status_code=422, detail="Body hasil tidak valid.")
    try:
        body = _validate_result_body(raw_body)
    except _ResultInvalid:
        _fail_invalid(db, parsed_id)
        raise HTTPException(status_code=422, detail="Hasil tidak valid.")

    if body["status"] == "failed":
        try:
            fail_job(db, parsed_id, (body["reason"] or "failed")[:120])
        except JobConflict:
            raise HTTPException(status_code=409, detail="Job tidak sedang diklaim.")
        return {"ok": True, "status": "failed"}

    try:
        complete_job(db, parsed_id, {"status": "done", "raw": body["raw"]})
    except JobConflict:
        raise HTTPException(status_code=409, detail="Job tidak sedang diklaim.")
    return {"ok": True, "status": "done"}
