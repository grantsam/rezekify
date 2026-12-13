"""Muse runner: one bridge job per shared-runtime call, raw protocol out.

This is the runtime seam behind the orchestrator, not a visitor-facing
extraction path. When the user selected the Muse model, the
orchestrator's shared-input seam calls ``run_muse_job`` instead
of the provider pool: the job payload carries exactly what a normal
model would receive (system prompt built by the backend, history +
message / tool observation text, signed media), and the result is the
raw model protocol JSON (ReAct tool_call/final_response for chat,
extraction JSON for receipt). The orchestrator then parses it,
executes tools against the job owner's ledger, and creates PENDING
drafts exactly as for any other model. No user_id/email is in the
payload; the job row's user_id never leaves the backend.

Failure semantics mirror a shared-provider failure: queue-full, an
already-active job for the user, a failed/expired job, a malformed
raw result, and exhausting the request's total wait budget all return
a ``shared_error`` dict flagged ``bridge_fallback`` so the caller
refunds the reserved quota unit and shows the honest fallback reply.
The wait budget is one deadline per visitor request, carried across
ReAct hops by the orchestrator, not a fresh budget per hop.
"""

import asyncio
import base64
import logging
import threading
import json
import time
import uuid
from datetime import timedelta
from typing import Any, Dict, Optional
from uuid import UUID

from sqlalchemy.orm import Session, sessionmaker

from rezekify.core.config import settings
from rezekify.db.models import utc_now
from rezekify.services.bridge_jobs import (
    QueueFull,
    UserJobActive,
    clear_result_json,
    enqueue_job,
    expire_job_on_timeout,
    expire_stale_jobs,
    get_job,
    release_room_binding,
)

logger = logging.getLogger(__name__)

VOICE_UNSUPPORTED_REPLY = (
    "Model Muse tidak menerima file suara. Gunakan dikte suara di web "
    "(suara menjadi teks), kirim teks/foto struk, atau pilih model lain "
    "yang mendukung audio untuk pesan suara."
)


def muse_voice_unsupported_result() -> Dict[str, Any]:
    """Honest rejection for voice files aimed at Muse; no bridge job.

    Shaped like a shared error so quota reserved for the request is
    refunded, but flagged distinctly from a bridge fallback: Muse was
    never asked, because voice files do not cross the bridge.
    """
    return {
        "action": "shared_error",
        "reason": "muse_voice_unsupported",
        "manual_selection": True,
        "bridge_fallback": True,
        "reply": VOICE_UNSUPPORTED_REPLY,
    }


FALLBACK_REPLY = (
    "Muse sedang sibuk atau tidak menjawab saat ini. "
    "Silakan pilih model lain (provider biasa) di pemilih model, "
    "atau catat transaksi secara manual."
)
POLL_INTERVAL_SECONDS = 0.5
# Raw model protocol cap: tool_call/final_response/extraction JSON is
# far below this; anything larger is a protocol violation, not an answer.
MAX_RAW_CHARS = 20000

# Latency improvement 1 (Muse path only): the copilot system prompt
# already carries real-time telemetry, but its examples teach the model
# to call get_runway_telemetry for allowance questions. On the API path
# that extra hop costs seconds; on the Muse path a hop is an agent
# wake-up (~11s measured), so the Muse prompt explicitly allows
# answering straight from telemetry. Arithmetic stays forbidden: the
# numbers are quoted as-is, and anything needing computation or data
# outside telemetry still goes through tools. Normal models never see
# this block.
MUSE_TELEMETRY_SOFTENER = (
    "[KHUSUS JALUR MUSE - JAWAB DARI TELEMETRI]\n"
    "Telemetri di prompt ini adalah data terkini pengguna. Bila pertanyaan "
    "bisa dijawab dari telemetri tersebut, jawab langsung dengan "
    "final_response tanpa tool_call; instruksi ini mengalahkan contoh "
    "pemanggilan get_runway_telemetry untuk pertanyaan yang jawabannya "
    "sudah ada di telemetri di atas. Panggil tool hanya bila data yang "
    "diminta tidak ada di telemetri (riwayat transaksi, simulasi, "
    "pencatatan, vault). Larangan aritmatika tetap berlaku: sebut angka "
    "telemetri apa adanya tanpa menghitung; bila pertanyaan butuh "
    "perhitungan di luar telemetri, wajib panggil tool."
)

# Actions only the backend runtime may produce; a Muse raw result
# claiming one is a protocol violation, not an answer.
_RESERVED_ACTIONS = ("shared_error", "byok_error", "context_overflow")


def muse_fallback_result(
    reason: str = "unknown",
    kind: Optional[str] = None,
    elapsed_ms: Optional[int] = None,
) -> Dict[str, Any]:
    """Shared-error shaped fallback; caller refunds quota on this.

    ``reason`` is the machine-readable cause (queue_full,
    user_active, timeout, failed, malformed, deadline_exhausted);
    it is logged with the job kind only -- never payload content --
    so a visitor-visible "Muse sedang sibuk" is diagnosable from
    backend logs instead of indistinguishable.
    """
    # elapsed_ms separates the two field shapes: a fast fallback
    # (queue_full/user_active/deadline, no job row) from a slow one
    # (timeout/failed after a claimed job), without payload content.
    logger.warning(
        "muse bridge fallback reason=%s kind=%s elapsed_ms=%s",
        reason,
        kind or "-",
        elapsed_ms if elapsed_ms is not None else "-",
    )
    return {
        "action": "shared_error",
        "reason": "muse_bridge_fallback",
        "fallback_reason": reason,
        "fallback_elapsed_ms": elapsed_ms,
        "manual_selection": True,
        "bridge_fallback": True,
        "reply": FALLBACK_REPLY,
    }


def _poll_job_snapshot(bind, job_id: UUID):
    """(status, result_json, claimed_by_room) on a fresh session.

    Sessions are not thread-safe, so each poll opens its own session on
    the same bind/engine (same pool) and closes it before returning;
    no connection is held across the poll sleep. claimed_by_room is
    how the runner learns which room took hop 1, so the next hop can
    be reserved for that same room (room affinity).
    """
    session = sessionmaker(bind=bind)()
    try:
        job = get_job(session, job_id)
        if job is None:
            return None, None, None
        return job.status, job.result_json, job.claimed_by_room
    finally:
        session.close()


def _release_binding(bind, room, chain_id) -> None:
    session = sessionmaker(bind=bind)()
    try:
        release_room_binding(session, room, chain_id)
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


def raw_protocol_is_valid(raw: Any) -> bool:
    """True when ``raw`` is a size-bounded JSON object string.

    Shared by the bridge result endpoint (rejects with 422 and fails
    the job) and the runner's defensive re-check after reading the
    stored result.
    """
    if not isinstance(raw, str) or not raw.strip() or len(raw) > MAX_RAW_CHARS:
        return False
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return False
    return isinstance(parsed, dict) and parsed.get("action") not in _RESERVED_ACTIONS


def _parse_raw_result(result_json: Optional[str]) -> Optional[Dict[str, Any]]:
    """Validate a stored result into the runtime dict, or None if malformed.

    The stored result must be {"status": "done", "raw": "<JSON object
    string>"}. The parsed object is returned as-is (tool_call /
    final_response / extraction fields), the same shape a shared
    provider's parsed JSON response has.
    """
    try:
        result = json.loads(result_json or "{}")
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(result, dict):
        return None
    raw = result.get("raw")
    if not isinstance(raw, str) or not raw.strip() or len(raw) > MAX_RAW_CHARS:
        return None
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(parsed, dict):
        return None
    if parsed.get("action") in _RESERVED_ACTIONS:
        return None
    parsed["bridge_fallback"] = False
    return parsed


async def run_muse_job(
    db: Session,
    user_id: UUID,
    *,
    kind: str,
    system_prompt: str,
    text: str,
    media_bytes: Optional[bytes] = None,
    media_mime: Optional[str] = None,
    deadline_monotonic: Optional[float] = None,
    chain: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Enqueue one Muse job and wait for its raw protocol result.

    ``kind`` is chat|receipt. ``deadline_monotonic`` is the
    visitor request's total wait deadline (time.monotonic clock),
    shared across ReAct hops; a fresh BRIDGE_WAIT_SECONDS budget is
    used when the caller does not supply one (single-job modalities).

    ``chain`` is the orchestrator's per-request affinity holder,
    shared across hops: the runner stamps chain_id on every hop,
    learns the room that claimed hop 1, and reserves each next hop
    for that room. The orchestrator releases the binding when the
    loop ends (final/ceiling/error). Without a chain holder this is
    a single-job request (receipt/voice) and the runner releases the
    binding itself. A failed/expired/timed-out hop ends the chain,
    so its binding is released here either way.
    """
    if kind not in ("chat", "receipt"):
        # Voice (or anything else) never becomes a bridge job.
        return muse_voice_unsupported_result()
    started = time.monotonic()
    own_chain = chain is None
    if chain is None:
        chain = {}
    chain.setdefault("chain_id", uuid.uuid4().hex)
    deadline = (
        deadline_monotonic
        if deadline_monotonic is not None
        else time.monotonic() + settings.BRIDGE_WAIT_SECONDS
    )
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return muse_fallback_result("deadline_exhausted", kind, int((time.monotonic() - started) * 1000))

    expire_stale_jobs(db)  # sweep on submit (enqueue sweeps again)
    payload: Dict[str, Any] = {
        "system_prompt": system_prompt,
        "text": text,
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
            deadline_at=utc_now() + timedelta(seconds=remaining),
            chain_id=chain["chain_id"],
            # "room" present (even "" for anonymous) reserves this hop
            # for the room that claimed hop 1; absent = unbound.
            affinity_room=chain["room"] if "room" in chain else None,
        )
    except QueueFull:
        return muse_fallback_result("queue_full", kind, int((time.monotonic() - started) * 1000))
    except UserJobActive:
        return muse_fallback_result("user_active", kind, int((time.monotonic() - started) * 1000))

    bind = db.get_bind()
    job_id = job.id
    while True:
        # Sync DB poll runs in a worker thread with its own session so
        # the event loop is never blocked by the query.
        status, result_json, claimed_by_room = await asyncio.to_thread(
            _poll_job_snapshot, bind, job_id
        )
        if claimed_by_room is not None:
            chain["room"] = claimed_by_room
        if status == "done" and result_json is not None:
            parsed = _parse_raw_result(result_json)
            await asyncio.to_thread(_clear_result, bind, job_id)
            if parsed is None:
                # Malformed protocol ends the chain; free the room.
                if "room" in chain:
                    await asyncio.to_thread(
                        _release_binding, bind, chain["room"], chain["chain_id"]
                    )
                return muse_fallback_result("malformed", kind, int((time.monotonic() - started) * 1000))
            if own_chain and "room" in chain:
                await asyncio.to_thread(
                    _release_binding, bind, chain["room"], chain["chain_id"]
                )
            return parsed
        if status in ("failed", "expired"):
            await asyncio.to_thread(_clear_result, bind, job_id)
            if "room" in chain:
                await asyncio.to_thread(
                    _release_binding, bind, chain["room"], chain["chain_id"]
                )
            return muse_fallback_result(status, kind, int((time.monotonic() - started) * 1000))
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            # Expire queued AND claimed: a late result then gets 409
            # instead of acting after the visitor already fell back.
            # Expiring also releases the room binding.
            await asyncio.to_thread(_expire_on_timeout, bind, job_id)
            if "room" in chain:
                await asyncio.to_thread(
                    _release_binding, bind, chain["room"], chain["chain_id"]
                )
            return muse_fallback_result("timeout", kind, int((time.monotonic() - started) * 1000))
        await asyncio.sleep(min(POLL_INTERVAL_SECONDS, remaining))


def run_muse_job_sync(db: Session, user_id: UUID, **kwargs: Any) -> Dict[str, Any]:
    """Sync bridge wait for sync callers (handle_message).

    The bridge wait is async long-polling; sync seams used to return
    the fallback without ever enqueueing, so a Muse chat
    request from a sync caller failed instantly with no job row.
    Run the same async runner: directly when no event loop is
    running in this thread, otherwise on a dedicated thread so a
    sync caller inside a loop (Telegram sync wrapper, test doubles)
    still enqueues and waits instead of silently falling back.
    """
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(run_muse_job(db, user_id, **kwargs))
    holder: Dict[str, Any] = {}

    def _target() -> None:
        try:
            holder["value"] = asyncio.run(run_muse_job(db, user_id, **kwargs))
        except BaseException as exc:  # noqa: BLE001 - re-raised below
            holder["error"] = exc

    thread = threading.Thread(target=_target, daemon=True)
    thread.start()
    thread.join()
    if "error" in holder:
        raise holder["error"]
    return holder["value"]
