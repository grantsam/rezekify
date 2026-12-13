"""Telegram Gateway Webhook Router for edge proxy update forwarding.

Deterministic commands are answered synchronously. AI updates (free
text, receipt photo, voice) are acknowledged immediately after the
dedup claim and processed in a background task with its own DB
session -- Muse hops can take tens of seconds, and holding the
webhook open would invite Telegram retries. The background task
sends a "sedang memproses" placeholder first, then the final reply;
a placeholder failure never blocks the answer.
"""

import logging
import secrets
from typing import Any, Dict, Optional
from fastapi import APIRouter, BackgroundTasks, Body, Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from rezekify.agent.key_pool import RotaryKeyPool
from rezekify.agent.orchestrator import AgentOrchestrator
from rezekify.api.deps import get_db, get_gemini_key_pool
from rezekify.core.config import settings
from rezekify.db.session import SessionLocal
from rezekify.gateway.telegram_bot import (
    TELEGRAM_PROCESSING_PLACEHOLDER,
    TelegramGateway,
    claim_update_id,
    download_telegram_file,
    send_telegram_message,
    update_is_deterministic,
)

logger = logging.getLogger(__name__)

gateway_router = APIRouter()
DUPLICATE_UPDATE_RESULT = "Update sudah diproses sebelumnya (duplikat)."
# Session factory for background AI processing; the request session
# is closed when the webhook acks, so the task opens its own.
_session_factory = SessionLocal


def _extract_chat_id(payload: Dict[str, Any]) -> Optional[int]:
    """Extracts integer chat_id from Telegram message or edited_message payload."""
    message = payload.get("message") or payload.get("edited_message") or {}
    chat = message.get("chat") if isinstance(message, dict) else None
    chat_id = chat.get("id") if isinstance(chat, dict) else None
    if isinstance(chat_id, int) and not isinstance(chat_id, bool):
        return chat_id
    return None


def _schedule_reply_if_needed(
    background_tasks: BackgroundTasks,
    payload: Dict[str, Any],
    result: str,
) -> None:
    """Queues a Telegram reply when bot token, chat_id, and result are valid."""
    if not settings.TELEGRAM_BOT_TOKEN or not result or result == DUPLICATE_UPDATE_RESULT:
        return
    chat_id = _extract_chat_id(payload)
    if chat_id is not None:
        background_tasks.add_task(send_telegram_message, chat_id, result)


def _verify_webhook_secret(secret_header: Optional[str]) -> None:
    """Validates Telegram webhook secret header and enforces configuration in production."""
    if not settings.TELEGRAM_WEBHOOK_SECRET and settings.ENVIRONMENT.lower() == "production":
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Telegram webhook secret must be configured in production.",
        )
    if settings.TELEGRAM_WEBHOOK_SECRET:
        if not secret_header or not secrets.compare_digest(
            secret_header, settings.TELEGRAM_WEBHOOK_SECRET
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Invalid Telegram webhook secret token",
            )


def _send_best_effort(chat_id: Optional[int], text: str) -> None:
    """Sends a Telegram message; failures are logged, never raised."""
    if chat_id is None or not text:
        return
    try:
        send_telegram_message(chat_id, text)
    except Exception:
        logger.warning("Telegram send failed in background task", exc_info=True)


async def _process_ai_update_background(
    payload: Dict[str, Any],
    key_pool: Optional[RotaryKeyPool],
) -> None:
    """Processes one AI update after the webhook ack.

    Own DB session (the request session is gone), placeholder first,
    final reply after the orchestrator finishes. The update_id was
    already claimed by the webhook, so retries cannot double-process.
    """
    chat_id = _extract_chat_id(payload)
    _send_best_effort(chat_id, TELEGRAM_PROCESSING_PLACEHOLDER)
    db = _session_factory()
    try:
        downloader = download_telegram_file if settings.TELEGRAM_BOT_TOKEN else None
        orchestrator = AgentOrchestrator(db=db, key_pool=key_pool)
        gateway = TelegramGateway(
            db=db,
            orchestrator=orchestrator,
            photo_downloader=downloader,
            voice_downloader=downloader,
        )
        result = await gateway.handle_update_async(payload, already_claimed=True)
    except Exception:
        logger.exception("Telegram AI background processing failed")
        result = (
            "Maaf, pesan Anda gagal diproses saat ini. "
            "Data keuangan Anda tetap aman; silakan kirim ulang beberapa saat lagi."
        )
    finally:
        db.close()
    if result and result != DUPLICATE_UPDATE_RESULT:
        _send_best_effort(chat_id, result)


@gateway_router.post("/telegram/webhook")
def telegram_webhook(
    background_tasks: BackgroundTasks,
    payload: Dict[str, Any] = Body(default_factory=dict),
    x_telegram_bot_api_secret_token: Optional[str] = Header(None, alias="X-Telegram-Bot-Api-Secret-Token"),
    db: Session = Depends(get_db),
    key_pool: RotaryKeyPool = Depends(get_gemini_key_pool),
) -> Dict[str, Any]:
    """Acks Telegram updates; AI processing runs in the background.

    Deterministic commands keep the synchronous reply (result in the
    response body, as before). AI updates claim their update_id for
    dedup, schedule background processing, and ack immediately.
    """
    _verify_webhook_secret(x_telegram_bot_api_secret_token)
    if update_is_deterministic(payload):
        downloader = download_telegram_file if settings.TELEGRAM_BOT_TOKEN else None
        orchestrator = AgentOrchestrator(db=db, key_pool=key_pool)
        gateway = TelegramGateway(
            db=db, orchestrator=orchestrator, photo_downloader=downloader, voice_downloader=downloader,
        )
        result = gateway.handle_update(payload)
        _schedule_reply_if_needed(background_tasks, payload, result)
        return {"status": "ok", "result": result}

    if not claim_update_id(payload.get("update_id")):
        return {"status": "ok", "result": DUPLICATE_UPDATE_RESULT}
    background_tasks.add_task(_process_ai_update_background, payload, key_pool)
    return {"status": "ok", "result": "accepted"}
