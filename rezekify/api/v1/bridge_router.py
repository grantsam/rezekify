"""Muse long-poll bridge endpoints (exhibition mode only).

The listener in the Muse VM holds GET /next; a visitor prompt claims
that hanging connection. Results come back via POST /jobs/{id}/result
and only ever create a PENDING confirmation draft. Media (receipt /
voice) is fetched through a short-lived signed URL and only while the
job is claimed with a live lease. No visitor identity is included in
any bridge response.

Duplicate/concurrent results: the claimed->done transition is atomic
and happens BEFORE create_draft, so exactly one result wins and
exactly one draft can be created; the loser gets 409.
"""

import asyncio
import base64
import hashlib
import hmac
import json
import math
import re
import time
from datetime import timezone
from decimal import Decimal, InvalidOperation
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
    JobConflict,
    claim_next_job,
    claim_result_win,
    complete_job,
    current_listener_generation,
    expire_stale_jobs,
    fail_job,
    fail_won_result,
    finish_won_result,
    get_job,
    job_is_claimed_live,
    next_listener_generation,
)
from rezekify.services.transaction_drafts import (
    DraftValidationError,
    create_draft,
    serialize_draft,
)

bridge_router = APIRouter()

# Rate limiting (in-memory, per worker; WEB_CONCURRENCY=2 doubles the
# effective ceiling, still far below flood levels):
# - Failed-auth traffic counts against a per-IP bucket (60/min). Only
#   failures count, so an anonymous flood from the same egress IP/NAT as
#   the legitimate listener cannot lock the listener out; the listener
#   IP is not fixed, so no allowlist is possible.
# - Validly signed traffic (next/result/media) counts against one global
#   bucket (120/min): the single listener reconnects every ~55s and adds
#   at most a media fetch + result post per job (queue max 5), so legit
#   use stays an order of magnitude below the cap, while a runaway or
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

MAX_REPLY_CHARS = 4000
MAX_TRANSCRIPTION_CHARS = 4000
MAX_NOTE_CHARS = 500
MAX_NAME_CHARS = 100
MAX_REASON_CHARS = 200
MAX_AMOUNT = Decimal("9999999999999.99")


def _media_signature(job_id: UUID, exp: int) -> str:
    secret = bridge_secret()
    return hmac.new(
        secret.encode(), f"media.{job_id}.{exp}".encode(), hashlib.sha256
    ).hexdigest()


def _job_payload(job) -> Dict[str, Any]:
    try:
        payload = json.loads(job.payload_json) if job.payload_json else {}
    except (json.JSONDecodeError, TypeError):
        payload = {}
    lease = job.lease_expires_at
    if lease is not None and lease.tzinfo is None:
        lease = lease.replace(tzinfo=timezone.utc)
    result: Dict[str, Any] = {
        "job_id": str(job.id),
        "kind": job.kind,
        "context": payload.get("context") or {},
        "lease_expires_at": lease.isoformat() if lease else None,
    }
    if payload.get("text") is not None:
        result["text"] = payload["text"]
    if payload.get("media_b64"):
        exp = int(time.time()) + MEDIA_URL_TTL_SECONDS
        result["media_url"] = (
            f"/api/v1/bridge/jobs/{job.id}/media?exp={exp}"
            f"&sig={_media_signature(job.id, exp)}"
        )
        result["media_mime"] = payload.get("media_mime")
    return result


def _next_generation(bind) -> int:
    """Bump listener generation on a fresh session; safe in a thread."""
    session = sessionmaker(bind=bind)()
    try:
        return next_listener_generation(session)
    finally:
        session.close()


def _poll_next_once(bind, generation: int):
    """One supersede-check + atomic claim on a fresh session (thread-safe).

    Returns ("superseded", None), ("job", payload), or ("empty", None).
    The session is closed before returning, so no pool connection is
    held across the poll sleep; claim semantics are unchanged.
    """
    session = sessionmaker(bind=bind)()
    try:
        if generation != current_listener_generation(session):
            return "superseded", None
        job = claim_next_job(session, lease_seconds=settings.BRIDGE_LEASE_SECONDS)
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
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """Long-poll for the next job; claims it atomically when one arrives.

    Each call bumps the DB listener generation; an older long-poll on
    any worker that sees a newer generation returns superseded. DB work
    runs via asyncio.to_thread with a fresh session per poll so the
    event loop is never blocked by sync queries.
    """
    bind = db.get_bind()
    generation = await asyncio.to_thread(_next_generation, bind)
    deadline = time.monotonic() + max(0.0, min(wait, MAX_WAIT_SECONDS))
    while True:
        outcome, payload = await asyncio.to_thread(
            _poll_next_once, bind, generation
        )
        if outcome == "superseded":
            return {"job": None, "superseded": True}
        if outcome == "job":
            return {"job": payload}
        if time.monotonic() >= deadline:
            return {"job": None}
        await asyncio.sleep(POLL_INTERVAL_SECONDS)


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


def _optional_str(body: Dict[str, Any], field: str, max_chars: int) -> Optional[str]:
    value = body.get(field)
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > max_chars:
        raise _ResultInvalid(field)
    return value


# Indonesian amount formats: "20.000" / "1.500.000" (dot thousands),
# "20.000,50" / "20000,50" (comma decimal), plain "20000" / "20000.50".
_AMOUNT_THOUSANDS_RE = re.compile(r"^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$")
_AMOUNT_COMMA_RE = re.compile(r"^\d+(?:,\d{1,2})?$")
_AMOUNT_DOT_RE = re.compile(r"^\d+\.\d{1,2}$")


def _parse_result_amount(raw: Any) -> Decimal:
    if isinstance(raw, bool) or raw is None:
        raise _ResultInvalid("amount")
    if isinstance(raw, (int, float)):
        if isinstance(raw, float) and not math.isfinite(raw):
            raise _ResultInvalid("amount")
        try:
            amount = Decimal(str(raw))
        except InvalidOperation:
            raise _ResultInvalid("amount")
    elif isinstance(raw, str):
        text = raw.strip()
        if text.lower().startswith("rp"):
            text = text[2:].strip()
        if _AMOUNT_THOUSANDS_RE.match(text):
            text = text.replace(".", "").replace(",", ".")
        elif _AMOUNT_COMMA_RE.match(text):
            text = text.replace(",", ".")
        elif not _AMOUNT_DOT_RE.match(text):
            raise _ResultInvalid("amount")
        try:
            amount = Decimal(text)
        except InvalidOperation:
            raise _ResultInvalid("amount")
    else:
        raise _ResultInvalid("amount")
    if not amount.is_finite() or amount <= 0 or amount > MAX_AMOUNT:
        raise _ResultInvalid("amount")
    return amount


def _validate_result_body(body: Any) -> Dict[str, Any]:
    """Strict schema check; raises _ResultInvalid on anything malformed."""
    if not isinstance(body, dict) or body.get("status") not in ("done", "failed"):
        raise _ResultInvalid("status")
    validated: Dict[str, Any] = {
        "status": body["status"],
        "reply": _optional_str(body, "reply", MAX_REPLY_CHARS),
        "transcription": _optional_str(
            body, "transcription", MAX_TRANSCRIPTION_CHARS
        ),
        "reason": _optional_str(body, "reason", MAX_REASON_CHARS),
        "extraction": None,
    }
    extraction = body.get("extraction")
    if extraction is not None:
        if not isinstance(extraction, dict):
            raise _ResultInvalid("extraction")
        action = extraction.get("action")
        if not isinstance(action, str) or len(action) > MAX_NAME_CHARS:
            raise _ResultInvalid("action")
        validated["extraction"] = {
            "action": action,
            "amount": _parse_result_amount(extraction.get("amount")),
            "account": _optional_str(extraction, "account", MAX_NAME_CHARS),
            "category": _optional_str(extraction, "category", MAX_NAME_CHARS),
            "to_account": _optional_str(extraction, "to_account", MAX_NAME_CHARS),
            "note": _optional_str(extraction, "note", MAX_NOTE_CHARS),
        }
    return validated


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
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """Accept a Muse result; extraction becomes a PENDING draft only."""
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
    user_id = job.user_id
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

    extraction = body["extraction"]
    if extraction is None:
        try:
            complete_job(
                db,
                parsed_id,
                {
                    "status": "done",
                    "reply": body["reply"],
                    "transcription": body["transcription"],
                },
            )
        except JobConflict:
            raise HTTPException(status_code=409, detail="Job tidak sedang diklaim.")
        return {"ok": True, "status": "done"}

    # Atomic claimed->done first: only the winner creates a draft.
    if not claim_result_win(db, parsed_id):
        raise HTTPException(status_code=409, detail="Job tidak sedang diklaim.")
    try:
        draft = create_draft(
            db,
            user_id=user_id,
            action=extraction["action"],
            amount=extraction["amount"],
            account_name=extraction["account"],
            category_name=extraction["category"],
            to_account_name=extraction["to_account"],
            description=extraction["note"],
            source_channel="MUSE_BRIDGE",
            raw_input_text=None,
        )
        draft_dict = serialize_draft(db, draft)
    except DraftValidationError as exc:
        db.rollback()
        fail_won_result(db, parsed_id, "validation")
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception:
        db.rollback()
        fail_won_result(db, parsed_id, "error")
        raise HTTPException(status_code=500, detail="Gagal membuat draf.")
    finish_won_result(
        db,
        parsed_id,
        draft.id,
        {
            "status": "done",
            "reply": body["reply"],
            "transcription": body["transcription"],
            "draft": draft_dict,
        },
    )
    return {"ok": True, "status": "done", "draft_id": str(draft.id)}
