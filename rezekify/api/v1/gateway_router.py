"""Telegram Gateway Webhook Router for edge proxy update forwarding."""

import secrets
from typing import Any, Dict, Optional
from fastapi import APIRouter, BackgroundTasks, Body, Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from rezekify.agent.key_pool import RotaryKeyPool
from rezekify.agent.orchestrator import AgentOrchestrator
from rezekify.api.deps import get_db, get_gemini_key_pool
from rezekify.core.config import settings
from rezekify.gateway.telegram_bot import (
    TelegramGateway,
    download_telegram_file,
    send_telegram_message,
)

gateway_router = APIRouter()
DUPLICATE_UPDATE_RESULT = "Update sudah diproses sebelumnya (duplikat)."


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


@gateway_router.post("/telegram/webhook")
def telegram_webhook(
    background_tasks: BackgroundTasks,
    payload: Dict[str, Any] = Body(default_factory=dict),
    x_telegram_bot_api_secret_token: Optional[str] = Header(None, alias="X-Telegram-Bot-Api-Secret-Token"),
    db: Session = Depends(get_db),
    key_pool: RotaryKeyPool = Depends(get_gemini_key_pool),
) -> Dict[str, Any]:
    """Processes incoming Telegram update payload forwarded by edge proxy."""
    _verify_webhook_secret(x_telegram_bot_api_secret_token)
    downloader = download_telegram_file if settings.TELEGRAM_BOT_TOKEN else None
    orchestrator = AgentOrchestrator(db=db, key_pool=key_pool)
    gateway = TelegramGateway(
        db=db, orchestrator=orchestrator, photo_downloader=downloader, voice_downloader=downloader,
    )
    result = gateway.handle_update(payload)
    _schedule_reply_if_needed(background_tasks, payload, result)
    return {"status": "ok", "result": result}
