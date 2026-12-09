"""Sliding-window conversation memory, prompt budgeting, and tiered chat storage recycle."""

from datetime import datetime, timedelta, timezone
import json
from typing import Any, Optional, Sequence
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.orm import Session

from rezekify.db.models import ChatMessage

# ponytail: fixed character budgets and retention windows; upgrade to model tokenizers
# and dedicated archive workers only if user scale or multi-model variance demands it.
SLIDING_WINDOW_MESSAGES = 8
MAX_HISTORY_ITEM_CHARS = 500
MAX_HISTORY_CHARS = 3_000
MAX_TOOL_OBSERVATION_CHARS = 6_000
MAX_PROMPT_CHARS = 18_000
TRACES_RETENTION_DAYS = 30
MESSAGES_RETENTION_DAYS = 90
MAX_MESSAGES_PER_USER = 500

_WINDOW_HEADER = "[RIWAYAT PERCAKAPAN TERKINI]"
_TINDAKAN_MARKER = "\n\n[TINDAKAN ASISTEN]:"
_OBSERVASI_MARKER = "[OBSERVASI DARI "
_DELETE_CHUNK_SIZE = 500


def _normalize_turn_text(content: Optional[str], max_chars: int = MAX_HISTORY_ITEM_CHARS) -> str:
    """Collapses internal whitespace/newlines and bounds single-turn length."""
    cleaned = " ".join((content or "").split())
    if max_chars <= 0:
        return ""
    if len(cleaned) > max_chars:
        if max_chars <= 3:
            return cleaned[:max_chars]
        return cleaned[: max_chars - 3].rstrip() + "..."
    return cleaned


def load_recent_chat_history(
    db: Session,
    user_id: UUID,
    *,
    exclude_message_id: Optional[UUID] = None,
    limit: int = SLIDING_WINDOW_MESSAGES,
) -> list[dict[str, str]]:
    """Loads up to `limit` newest chat turns for a user in chronological order."""
    if limit <= 0 or db is None:
        return []
    query = db.query(ChatMessage).filter(ChatMessage.user_id == user_id)
    if exclude_message_id is not None:
        query = query.filter(ChatMessage.id != exclude_message_id)
    rows = (
        query.order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc())
        .limit(limit)
        .all()
    )
    if not isinstance(rows, (list, tuple)):
        return []

    history: list[dict[str, str]] = []
    for msg in reversed(rows):
        clean_text = _normalize_turn_text(getattr(msg, "content", None), MAX_HISTORY_ITEM_CHARS)
        if not clean_text:
            continue
        history.append({"role": str(getattr(msg, "role", "user")), "content": clean_text})
    return history


def format_conversation_window(
    history: Sequence[dict[str, str]],
    max_chars: int = MAX_HISTORY_CHARS,
) -> str:
    """Formats recent turns as Pengguna/Asisten transcript, dropping oldest turns to fit `max_chars`."""
    if not history or max_chars <= 0:
        return ""
    lines: list[str] = []
    for item in history:
        speaker = "Asisten" if item.get("role") == "assistant" else "Pengguna"
        content = " ".join(str(item.get("content") or "").split())
        if content:
            lines.append(f"{speaker}: {content}")

    while lines:
        block = f"{_WINDOW_HEADER}\n" + "\n".join(lines)
        if len(block) <= max_chars:
            return block
        lines.pop(0)
    return ""


def _binary_shrink_list(
    base_dict: dict[str, Any],
    list_key: str,
    orig_list: list[Any],
    max_chars: int,
) -> Optional[str]:
    """Finds largest sublist of `orig_list` fitting `max_chars` while keeping metadata."""
    orig_len = len(orig_list)
    low, high = 0, orig_len - 1
    best: Optional[str] = None
    while low <= high:
        mid = (low + high) // 2
        candidate = dict(base_dict)
        candidate[list_key] = orig_list[:mid]
        candidate["truncated"] = True
        candidate["total_items"] = orig_len
        candidate["shown_items"] = mid
        encoded = json.dumps(candidate, default=str)
        if len(encoded) <= max_chars:
            best = encoded
            low = mid + 1
        else:
            high = mid - 1
    return best


def _fallback_truncate_json(raw: str, max_chars: int) -> str:
    """Truncates unstructured payloads cleanly within `max_chars` without breaking JSON."""
    if max_chars <= 0:
        return ""
    if max_chars <= 3:
        return raw[:max_chars]
    if max_chars >= 40:
        wrapper_overhead = len(json.dumps({"truncated": True, "preview": ""}))
        preview_budget = max_chars - wrapper_overhead - 3
        if preview_budget > 0:
            candidate = json.dumps(
                {"truncated": True, "preview": raw[:preview_budget] + "..."},
                default=str,
            )
            if len(candidate) <= max_chars:
                return candidate
    return raw[: max_chars - 3] + "..."


def truncate_tool_observation(
    observation: Any,
    max_chars: int = MAX_TOOL_OBSERVATION_CHARS,
) -> str:
    """Serializes tool observation and shrinks large `items`/`groups` lists within `max_chars`."""
    raw = json.dumps(observation, default=str)
    if max_chars <= 0:
        return ""
    if len(raw) <= max_chars:
        return raw

    if isinstance(observation, dict):
        shrunk = dict(observation)
        list_keys = [
            key
            for key in ("items", "groups")
            if isinstance(shrunk.get(key), list) and len(shrunk[key]) > 0
        ]
        list_keys.sort(key=lambda k: len(shrunk[k]), reverse=True)
        for key in list_keys:
            orig_list = shrunk[key]
            best = _binary_shrink_list(shrunk, key, orig_list, max_chars)
            if best is not None:
                return best
            shrunk[key] = []
    return _fallback_truncate_json(raw, max_chars)


def _split_prompt_prefix(context: str) -> tuple[str, str]:
    """Splits optional `[RIWAYAT...]` prefix from `PENGGUNA: ...` tail."""
    if context.startswith("PENGGUNA:"):
        return "", context
    marker = "\n\nPENGGUNA:"
    idx = context.find(marker)
    if idx != -1:
        return context[:idx], context[idx + 2 :]
    single_marker = "\nPENGGUNA:"
    idx = context.find(single_marker)
    if idx != -1:
        return context[:idx], context[idx + 1 :]
    return "", context


def _trim_window_prefix(prefix: str, suffix: str, max_chars: int) -> Optional[str]:
    """Drops oldest `[RIWAYAT...]` turns until `prefix + suffix` fits `max_chars`."""
    if not prefix or not prefix.startswith("[RIWAYAT"):
        return None
    lines = prefix.splitlines()
    if len(lines) <= 1:
        return None
    header, turns = lines[0], lines[1:]
    while turns:
        candidate_prefix = f"{header}\n" + "\n".join(turns)
        combined = f"{candidate_prefix}\n\n{suffix}"
        if len(combined) <= max_chars:
            return combined
        turns.pop(0)
    return None


def _clip_text(text: str, budget: int) -> str:
    """Clips text cleanly to `budget` characters."""
    if budget <= 0:
        return ""
    if len(text) <= budget:
        return text
    if budget <= 3:
        return text[:budget]
    return text[: budget - 3].rstrip() + "..."


def _fit_prompt_and_latest_tail(prompt_part: str, latest_hop: str, max_chars: int) -> str:
    """Preserves `PENGGUNA:` prompt and latest `[OBSERVASI ...]` tail within `max_chars`."""
    obs_idx = latest_hop.find(_OBSERVASI_MARKER)
    tail_section = latest_hop[obs_idx:] if obs_idx != -1 else latest_hop
    if len(prompt_part) + 2 + len(tail_section) <= max_chars:
        return f"{prompt_part}\n\n{tail_section}" if tail_section else prompt_part

    if not tail_section:
        return _clip_text(prompt_part, max_chars)
    if len(prompt_part) <= (max_chars - 2) // 2:
        p_budget = len(prompt_part)
    else:
        p_budget = max(40, (max_chars - 2) // 2)
    o_budget = max_chars - 2 - p_budget
    if o_budget <= 0:
        return _clip_text(prompt_part, max_chars)
    return f"{_clip_text(prompt_part, p_budget)}\n\n{_clip_text(tail_section, o_budget)}"


def trim_history_context(context: str, max_chars: int = MAX_PROMPT_CHARS) -> str:
    """Trims oldest conversation/action blocks while keeping `PENGGUNA:` and latest observation."""
    if max_chars <= 0:
        return ""
    if len(context) <= max_chars:
        return context

    prefix, suffix = _split_prompt_prefix(context)
    trimmed_with_window = _trim_window_prefix(prefix, suffix, max_chars)
    if trimmed_with_window is not None:
        return trimmed_with_window

    if len(suffix) <= max_chars:
        return suffix

    blocks = suffix.split(_TINDAKAN_MARKER)
    prompt_part = blocks[0]
    action_blocks = [f"{_TINDAKAN_MARKER}{b}" for b in blocks[1:]]

    while len(action_blocks) > 1:
        action_blocks.pop(0)
        candidate = prompt_part + "".join(action_blocks)
        if len(candidate) <= max_chars:
            return candidate

    latest_hop = action_blocks[0].lstrip("\n") if action_blocks else ""
    return _fit_prompt_and_latest_tail(prompt_part, latest_hop, max_chars)


def _strip_old_trace_metadata(db: Session, traces_cutoff: datetime) -> int:
    """Strips `traces` and `thought` keys from metadata_json on messages older than `traces_cutoff`."""
    rows = (
        db.query(ChatMessage)
        .filter(
            ChatMessage.created_at < traces_cutoff,
            ChatMessage.metadata_json.isnot(None),
        )
        .all()
    )
    stripped = 0
    for row in rows:
        raw = row.metadata_json
        if not raw:
            continue
        try:
            data = json.loads(raw)
        except Exception:
            if '"traces"' in raw or '"thought"' in raw:
                row.metadata_json = None
                stripped += 1
            continue
        if not isinstance(data, dict) or ("traces" not in data and "thought" not in data):
            continue
        data.pop("traces", None)
        data.pop("thought", None)
        row.metadata_json = json.dumps(data) if data else None
        stripped += 1
    return stripped


def _prune_excess_user_messages(db: Session, max_per_user: int) -> int:
    """Deletes oldest messages beyond `max_per_user` per user in dialect-safe chunks."""
    if max_per_user < 0:
        return 0
    over_cap_users = (
        db.query(ChatMessage.user_id)
        .group_by(ChatMessage.user_id)
        .having(func.count(ChatMessage.id) > max_per_user)
        .all()
    )
    capped_deleted = 0
    for (uid,) in over_cap_users:
        excess_rows = (
            db.query(ChatMessage.id)
            .filter(ChatMessage.user_id == uid)
            .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc())
            .offset(max_per_user)
            .all()
        )
        excess_ids = [row[0] for row in excess_rows]
        for idx in range(0, len(excess_ids), _DELETE_CHUNK_SIZE):
            chunk = excess_ids[idx : idx + _DELETE_CHUNK_SIZE]
            deleted = (
                db.query(ChatMessage)
                .filter(ChatMessage.id.in_(chunk))
                .delete(synchronize_session=False)
            )
            capped_deleted += int(deleted or 0)
    return capped_deleted


def recycle_chat_storage(
    db: Session,
    *,
    now: Optional[datetime] = None,
    traces_days: int = TRACES_RETENTION_DAYS,
    messages_days: int = MESSAGES_RETENTION_DAYS,
    max_per_user: int = MAX_MESSAGES_PER_USER,
) -> dict[str, int]:
    """Applies tiered retention on chat_messages without touching financial ledger tables."""
    current_time = now or datetime.now(timezone.utc)
    if current_time.tzinfo is None:
        current_time = current_time.replace(tzinfo=timezone.utc)
    else:
        current_time = current_time.astimezone(timezone.utc)

    traces_cutoff = current_time - timedelta(days=traces_days)
    messages_cutoff = current_time - timedelta(days=messages_days)

    expired_deleted = (
        db.query(ChatMessage)
        .filter(ChatMessage.created_at < messages_cutoff)
        .delete(synchronize_session=False)
    )
    stripped_traces = _strip_old_trace_metadata(db, traces_cutoff)
    if stripped_traces > 0:
        db.flush()
    capped_deleted = _prune_excess_user_messages(db, max_per_user)
    db.commit()

    return {
        "stripped_traces": stripped_traces,
        "expired_deleted": int(expired_deleted or 0),
        "capped_deleted": capped_deleted,
    }
