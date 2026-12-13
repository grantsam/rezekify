"""Dashboard and Analytics Router."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import json
from typing import Annotated, Any, Dict, List, Literal, Optional, Union
from uuid import UUID
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field, PlainSerializer
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session, selectinload

from rezekify.agent.key_pool import RotaryKeyPool
from rezekify.agent.orchestrator import AgentOrchestrator, strip_markdown_for_plain_text
from rezekify.api.deps import get_current_user, get_db, get_gemini_key_pool
from rezekify.core.rate_limit import RateLimiter
from rezekify.db.models import (
    Account,
    Category,
    ChatMessage,
    EntryType,
    PlatformAIConfig,
    Transaction,
    TransactionDraft,
    User,
)
from rezekify.schemas.chat import (
    ChatMessageResponse,
    DraftSummary,
    EnrichedChatResponse,
    TelemetrySnapshot,
    TransactionSummary,
)
from rezekify.services.ai_guardrails import (
    check_input_guardrail,
    sanitize_agent_reply,
    sanitize_trace_value,
)
from rezekify.services.ai_quota import (
    check_burst_rate_limit,
    format_burst_limit_message,
    get_or_create_platform_config,
    is_user_using_byok,
    record_guardrail_block,
    record_rate_limit_hit,
    refund_shared_quota,
    reserve_shared_quota,
)
from rezekify.services.media_security import (
    ALLOWED_RECEIPT_MIMES as ALLOWED_RECEIPT_MIMES,
    ALLOWED_VOICE_MIMES as ALLOWED_VOICE_MIMES,
    MAX_WEB_RECEIPT_BYTES,
    MAX_WEB_VOICE_BYTES,
    read_upload_bounded,
    sanitize_filename,
    validate_and_sanitize_image,
    validate_audio_payload,
)
from rezekify.services.bridge_visitor import run_muse_bridge
from rezekify.services.runway import RunwayService
from rezekify.services.shared_ai import is_muse_model_active

dashboard_router = APIRouter()
analytics_router = APIRouter()

# ponytail: in-memory sliding window rate limiter; upgrade to Redis-backed limiter when scaling horizontally.
ai_chat_limiter = RateLimiter(max_requests=15, window_seconds=60)
ai_receipt_limiter = RateLimiter(max_requests=5, window_seconds=60)

MAX_RECEIPT_BYTES = MAX_WEB_RECEIPT_BYTES
MAX_VOICE_BYTES = MAX_WEB_VOICE_BYTES


class UpcomingBillResponse(BaseModel):
    name: str
    target_amount: Decimal
    allocated_amount: Decimal
    target_date: date
    days_until_due: int
    vault_id: Optional[UUID] = None


class SurvivalGuidanceResponse(BaseModel):
    headline: str
    message: str
    tactical_action: str
    tone: Literal["CRITICAL", "WARNING", "HEALTHY"]


class DashboardSummaryResponse(BaseModel):
    total_liquid_cash: Decimal
    vault_locked_cash: Decimal
    operational_free_cash: Decimal
    total_liability_debt: Decimal = Decimal("0.00")
    days_remaining: int
    daily_safe_runway: Decimal
    health_status: str
    upcoming_bills: List[UpcomingBillResponse]
    today_spent: Decimal = Decimal("0.00")
    safe_runway_threshold: Decimal = Decimal("30000.00")
    survival_guidance: SurvivalGuidanceResponse


class ChatRequest(BaseModel):
    message: str


class ChatResponse(BaseModel):
    reply: str


class VoiceChatResponse(BaseModel):
    reply: str
    transcription: str = ""


class SimulatePurchaseRequest(BaseModel):
    planned_amount: Decimal


class SimulatePurchaseResponse(BaseModel):
    current_daily_runway: Decimal
    projected_daily_runway: Decimal
    daily_drop_amount: Decimal
    is_safe: bool
    advice: str
    total_liability_debt: Decimal = Decimal("0.00")




class DailySpendingItemModel(BaseModel):
    date: date
    day_label: str = Field(..., description="Localized Indonesian day abbreviation (e.g. Sen, Sel, Rab)")
    amount: Decimal = Field(..., description="Total expenses recorded on this day")
    safe_runway_threshold: Decimal = Field(..., description="Benchmark daily safe runway threshold")
    is_over_budget: bool = Field(..., description="True if amount exceeds safe_runway_threshold")


class DailySpendingResponse(BaseModel):
    period: Literal["daily"]
    daily_safe_runway: Decimal
    total_spent_in_period: Decimal
    items: List[DailySpendingItemModel]


class CategorySpendingItemModel(BaseModel):
    category_id: Optional[UUID] = None
    category_name: str
    amount: Decimal
    percentage: Decimal = Field(..., description="Percentage of total cycle spending, e.g. 42.5")
    color: str
    budget_limit: Optional[Decimal] = None
    budget_spent_pct: Optional[Decimal] = None
    budget_status: Optional[str] = None


class MonthlySpendingResponse(BaseModel):
    period: Literal["monthly"]
    cycle_start_date: date
    cycle_end_date: date
    total_spent: Decimal
    items: List[CategorySpendingItemModel]


DecimalFloat = Annotated[Decimal, PlainSerializer(lambda x: float(x) if x is not None else 0.0, return_type=float)]


class CashflowSummaryResponse(BaseModel):
    period: Literal["cashflow"] = "cashflow"
    cycle_start_date: date
    cycle_end_date: date
    total_income: DecimalFloat
    total_expense: DecimalFloat
    net_cashflow: DecimalFloat
    savings_rate: DecimalFloat
    status: Literal["HEALTHY", "WARNING", "CRITICAL"]


SpendingBreakdownResponse = Union[DailySpendingResponse, MonthlySpendingResponse, CashflowSummaryResponse]


@dashboard_router.get("/summary", response_model=DashboardSummaryResponse)
def get_dashboard_summary(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Calculates deterministic liquid free cash and dynamic daily safe runway."""
    service = RunwayService(db)
    report = service.calculate_runway(user_id=current_user.id, use_cache=False)
    guidance = report.survival_guidance or RunwayService._build_survival_guidance(
        operational_free=report.operational_free_cash,
        daily_safe=report.daily_safe_runway,
        days_remaining=report.days_remaining,
        safe_runway_threshold=report.safe_runway_threshold,
    )
    return DashboardSummaryResponse(
        total_liquid_cash=report.total_liquid_cash,
        vault_locked_cash=report.vault_locked_cash,
        operational_free_cash=report.operational_free_cash,
        total_liability_debt=report.total_liability_debt,
        days_remaining=report.days_remaining,
        daily_safe_runway=report.daily_safe_runway,
        health_status=report.health_status,
            upcoming_bills=[
                UpcomingBillResponse(
                    name=b.name,
                    target_amount=b.target_amount,
                    allocated_amount=b.allocated_amount,
                    target_date=b.target_date,
                    days_until_due=b.days_until_due,
                    vault_id=b.vault_id,
                )
                for b in report.upcoming_bills
            ],
        today_spent=report.today_spent,
        safe_runway_threshold=report.safe_runway_threshold,
        survival_guidance=SurvivalGuidanceResponse(
            headline=guidance.headline,
            message=guidance.message,
            tactical_action=guidance.tactical_action,
            tone=guidance.tone,
        ),
    )


def _build_transaction_summary(tx: Transaction, db: Session) -> Optional[TransactionSummary]:
    if not tx:
        return None
    amount = Decimal("0")
    account_name = None
    category_name = None
    account_balance_after = None
    tx_type = "EXPENSE"

    for entry in tx.ledger_entries:
        if entry.account_id:
            acc = db.query(Account).filter(Account.id == entry.account_id).first()
            if acc:
                account_name = acc.name
                account_balance_after = acc.current_balance
            amount = entry.amount
            if entry.entry_type == EntryType.CREDIT:
                tx_type = "EXPENSE"
            elif entry.entry_type == EntryType.DEBIT:
                tx_type = "INCOME"
        if entry.category_id:
            cat = db.query(Category).filter(Category.id == entry.category_id).first()
            if cat:
                category_name = cat.name

    return TransactionSummary(
        id=tx.id,
        amount=amount,
        account_name=account_name,
        category_name=category_name,
        description=tx.description,
        type=tx_type,
        account_balance_after=account_balance_after,
    )


def _resolve_draft_summary(msg: ChatMessage, db: Session) -> Optional[DraftSummary]:
    if not msg.metadata_json:
        return None
    try:
        data = json.loads(msg.metadata_json)
    except Exception:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("draft"), dict):
        return None
    raw = data["draft"]
    draft_id = raw.get("id")
    if draft_id:
        try:
            live = (
                db.query(TransactionDraft)
                .filter(TransactionDraft.id == UUID(str(draft_id)), TransactionDraft.user_id == msg.user_id)
                .first()
            )
        except Exception:
            live = None
        if live is not None:
            from rezekify.services.transaction_drafts import serialize_draft

            return DraftSummary(**serialize_draft(db, live))
    try:
        return DraftSummary(**raw)
    except Exception:
        return None


def _resolve_tx_summary(msg: ChatMessage, db: Session) -> Optional[TransactionSummary]:
    if msg.metadata_json:
        try:
            data = json.loads(msg.metadata_json)
            if isinstance(data, dict) and data.get("transaction"):
                return TransactionSummary(**data["transaction"])
        except Exception:
            pass
    tx = msg.transaction
    if not tx and msg.transaction_id:
        tx = db.query(Transaction).filter(Transaction.id == msg.transaction_id).first()
    if tx:
        return _build_transaction_summary(tx, db)
    return None


@dashboard_router.get("/ai-chat/messages", response_model=List[ChatMessageResponse])
def get_chat_messages(
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    before_id: Optional[UUID] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[ChatMessageResponse]:
    """Retrieves chronological chat message history for the authenticated user."""
    query = (
        db.query(ChatMessage)
        .options(selectinload(ChatMessage.transaction).selectinload(Transaction.ledger_entries))
        .filter(ChatMessage.user_id == current_user.id)
    )
    if before_id is not None:
        anchor = (
            db.query(ChatMessage)
            .filter(ChatMessage.id == before_id, ChatMessage.user_id == current_user.id)
            .first()
        )
        if anchor is None:
            raise HTTPException(status_code=404, detail="Pesan acuan tidak ditemukan.")
        query = query.filter(
            or_(
                ChatMessage.created_at < anchor.created_at,
                and_(
                    ChatMessage.created_at == anchor.created_at,
                    ChatMessage.id < anchor.id,
                ),
            )
        )

    messages = list(
        reversed(
            query.order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc())
            .offset(offset)
            .limit(limit)
            .all()
        )
    )
    results = []
    for msg in messages:
        tx_summary = _resolve_tx_summary(msg, db)
        meta = None
        if msg.metadata_json:
            try:
                meta = json.loads(msg.metadata_json)
            except Exception:
                meta = {"raw": msg.metadata_json}
        results.append(
            ChatMessageResponse(
                id=msg.id,
                role=msg.role,
                content=msg.content,
                transaction_id=msg.transaction_id,
                transaction=tx_summary,
                draft=_resolve_draft_summary(msg, db),
                metadata=meta,
                created_at=msg.created_at,
            )
        )
    return results


@dashboard_router.delete("/ai-chat/messages")
def clear_chat_messages(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Deletes all chat messages for current user without affecting underlying ledger transactions."""
    db.query(ChatMessage).filter(ChatMessage.user_id == current_user.id).delete(synchronize_session=False)
    db.commit()
    return {"status": "cleared"}


def _next_chat_timestamp(db: Session, user_id: UUID) -> datetime:
    """Returns a strictly monotonic UTC timestamp for a user's chat messages."""
    now = datetime.now(timezone.utc)
    latest_ts = (
        db.query(ChatMessage.created_at)
        .filter(ChatMessage.user_id == user_id)
        .order_by(ChatMessage.created_at.desc())
        .limit(1)
        .scalar()
    )
    if isinstance(latest_ts, datetime):
        if latest_ts.tzinfo is None:
            latest_ts = latest_ts.replace(tzinfo=timezone.utc)
        if now <= latest_ts:
            return latest_ts + timedelta(microseconds=1)
    return now


def _sanitize_thought_and_traces(
    res: Any,
) -> tuple[Optional[str], Optional[List[Dict[str, Any]]]]:
    """Sanitizes optional thought and trace payloads before persisting or returning to clients."""
    if not isinstance(res, dict):
        return None, None
    raw_thought = res.get("thought")
    thought = (
        sanitize_agent_reply(raw_thought)
        if isinstance(raw_thought, str) and raw_thought
        else None
    )
    raw_traces = res.get("traces")
    traces = sanitize_trace_value(raw_traces) if isinstance(raw_traces, list) else None
    return thought, traces


def _persist_assistant_chat_message(
    db: Session,
    user_id: UUID,
    res: Any,
    reply: str,
) -> tuple[ChatMessage, Optional[TransactionSummary], Optional[TelemetrySnapshot], Optional[DraftSummary]]:
    """Persists assistant ChatMessage with monotonic timestamp and enriched summaries."""
    tx_id = res.get("transaction_id") if isinstance(res, dict) else None
    tx_dict = res.get("transaction") if isinstance(res, dict) else None
    draft_dict = res.get("draft") if isinstance(res, dict) else None
    telemetry_dict = res.get("telemetry") if isinstance(res, dict) else None

    if telemetry_dict is None:
        try:
            runway = RunwayService(db).calculate_runway(user_id)
            telemetry_dict = {
                "operational_free_cash": runway.operational_free_cash,
                "daily_safe_runway": runway.daily_safe_runway,
                "days_remaining": runway.days_remaining,
                "health_status": runway.health_status,
            }
        except Exception:
            telemetry_dict = None

    safe_thought, safe_traces = _sanitize_thought_and_traces(res)
    meta_to_store: dict[str, Any] = {}
    if tx_dict:
        meta_to_store["transaction"] = json.loads(json.dumps(tx_dict, default=str))
    if draft_dict:
        meta_to_store["draft"] = json.loads(json.dumps(draft_dict, default=str))
    if telemetry_dict:
        meta_to_store["telemetry"] = json.loads(json.dumps(telemetry_dict, default=str))
    if safe_traces:
        meta_to_store["traces"] = json.loads(json.dumps(safe_traces, default=str))
    if safe_thought:
        meta_to_store["thought"] = safe_thought

    assistant_msg = ChatMessage(
        user_id=user_id,
        role="assistant",
        content=reply,
        transaction_id=tx_id,
        metadata_json=json.dumps(meta_to_store) if meta_to_store else None,
        created_at=_next_chat_timestamp(db, user_id),
    )
    db.add(assistant_msg)
    db.commit()
    db.refresh(assistant_msg)

    tx_summary = TransactionSummary(**tx_dict) if tx_dict else None
    draft_summary = DraftSummary(**draft_dict) if draft_dict else None
    telemetry_snap = TelemetrySnapshot(**telemetry_dict) if telemetry_dict else None
    return assistant_msg, tx_summary, telemetry_snap, draft_summary


def _check_ai_burst_or_raise(
    db: Session, user_id: UUID, is_media: bool, is_byok: bool, config: PlatformAIConfig
) -> None:
    """Enforces dynamic cross-channel burst rate limit and records hits on rejection."""
    retry_after = check_burst_rate_limit(user_id, is_media=is_media, is_byok=is_byok, config=config)
    if retry_after > 0:
        record_rate_limit_hit(db, user_id)
        raise HTTPException(
            status_code=429,
            detail=format_burst_limit_message(retry_after, is_media),
            headers={"Retry-After": str(retry_after)},
        )


def _run_layer1_guardrail(
    db: Session, user_id: UUID, text: Optional[str], mode: str
) -> Optional[str]:
    """Runs Layer 1 input pre-filter; records block metric and returns refusal if blocked."""
    decision = check_input_guardrail(text, mode=mode)
    if not decision.allowed:
        record_guardrail_block(db, user_id)
        return decision.refusal_message or "Permintaan di luar topik keuangan pribadi tidak dapat diproses."
    return None


def _reserve_quota_if_shared(
    db: Session, user: User, is_byok: bool, config: PlatformAIConfig
) -> bool:
    """Reserves 1 Shared daily quota unit when user is on SYSTEM; raises 429/503 if denied."""
    if is_byok:
        return False
    allowed, msg, status_code = reserve_shared_quota(db, user, config)
    if not allowed:
        raise HTTPException(status_code=status_code, detail=msg)
    return True


def _refund_if_bridge_fallback(
    db: Session, user_id: UUID, reserved_shared: bool, res: Any
) -> None:
    """Refunds the Muse reservation when the bridge fell back (no answer).

    Queue-full, failed/expired job, and visitor timeout all return
    bridge_fallback=True; a successful Muse answer keeps the deduction,
    mirroring _refund_if_shared_failed for the shared-provider path.
    """
    if reserved_shared and isinstance(res, dict) and res.get("bridge_fallback"):
        refund_shared_quota(db, user_id)


def _refund_if_shared_failed(
    db: Session, user_id: UUID, reserved_shared: bool, res: Any
) -> None:
    """Refunds 1 Shared quota unit when all shared providers fail technically."""
    if not reserved_shared:
        return
    if isinstance(res, dict) and (res.get("is_infrastructure_failure") or res.get("action") == "shared_error"):
        refund_shared_quota(db, user_id)


def _persist_guardrail_refusal(
    db: Session,
    user_id: UUID,
    user_content: str,
    refusal: str,
    user_meta: Optional[dict[str, Any]] = None,
) -> EnrichedChatResponse:
    """Saves user turn and Layer 1 refusal reply without invoking LLM or consuming quota."""
    user_msg = ChatMessage(
        user_id=user_id,
        role="user",
        content=user_content,
        metadata_json=json.dumps(user_meta) if user_meta else None,
        created_at=_next_chat_timestamp(db, user_id),
    )
    db.add(user_msg)
    db.commit()
    assistant_msg, _, telemetry_snap, _ = _persist_assistant_chat_message(
        db=db, user_id=user_id, res={}, reply=refusal
    )
    return EnrichedChatResponse(
        reply=refusal,
        message_id=assistant_msg.id,
        transaction=None,
        telemetry=telemetry_snap,
    )


def _bridge_response(
    db: Session, user_id: UUID, res: Dict[str, Any]
) -> EnrichedChatResponse:
    """Persists a Muse bridge result/fallback as the assistant turn."""
    reply = sanitize_agent_reply(
        strip_markdown_for_plain_text(str(res.get("reply") or ""))
    )[:4000]
    assistant_msg, tx_summary, telemetry_snap, draft_summary = (
        _persist_assistant_chat_message(db=db, user_id=user_id, res=res, reply=reply)
    )
    raw_transcription = res.get("transcription")
    transcription = (
        sanitize_agent_reply(
            strip_markdown_for_plain_text(raw_transcription)
        )[:4000]
        if isinstance(raw_transcription, str) and raw_transcription
        else None
    )
    meta = {}
    if assistant_msg.metadata_json:
        try:
            meta = json.loads(assistant_msg.metadata_json)
        except Exception:
            meta = {}
    if transcription:
        meta["transcription"] = transcription
    if res.get("bridge_fallback"):
        meta["bridge_fallback"] = True
    if meta:
        assistant_msg.metadata_json = json.dumps(meta)
        db.commit()
    return EnrichedChatResponse(
        reply=reply,
        message_id=assistant_msg.id,
        transaction=tx_summary,
        draft=draft_summary,
        telemetry=telemetry_snap,
        transcription=transcription,
        bridge_fallback=bool(res.get("bridge_fallback")),
    )


@dashboard_router.post("/ai-chat", response_model=EnrichedChatResponse)
async def ai_chat_omni_input(
    req: ChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    key_pool: RotaryKeyPool = Depends(get_gemini_key_pool),
) -> EnrichedChatResponse:
    """Processes natural language omni-input into ledger mutations and persists conversation history."""
    config = get_or_create_platform_config(db)
    if is_muse_model_active(db, current_user.id):
        _check_ai_burst_or_raise(
            db, current_user.id, is_media=False, is_byok=False, config=config
        )
        refusal = _run_layer1_guardrail(
            db, current_user.id, req.message, config.guardrail_mode
        )
        if refusal is not None:
            return _persist_guardrail_refusal(db, current_user.id, req.message, refusal)
        reserved_shared = _reserve_quota_if_shared(db, current_user, False, config)
        user_msg = ChatMessage(
            user_id=current_user.id,
            role="user",
            content=req.message,
            created_at=_next_chat_timestamp(db, current_user.id),
        )
        db.add(user_msg)
        db.commit()
        try:
            res = await run_muse_bridge(
                db, current_user.id, kind="text", text=req.message
            )
        except Exception:
            if reserved_shared:
                refund_shared_quota(db, current_user.id)
            raise
        _refund_if_bridge_fallback(db, current_user.id, reserved_shared, res)
        return _bridge_response(db, current_user.id, res)
    is_byok = is_user_using_byok(db, current_user.id)
    _check_ai_burst_or_raise(db, current_user.id, is_media=False, is_byok=is_byok, config=config)

    refusal = _run_layer1_guardrail(db, current_user.id, req.message, config.guardrail_mode)
    if refusal is not None:
        return _persist_guardrail_refusal(db, current_user.id, req.message, refusal)

    reserved_shared = _reserve_quota_if_shared(db, current_user, is_byok, config)

    user_msg = ChatMessage(
        user_id=current_user.id,
        role="user",
        content=req.message,
        created_at=_next_chat_timestamp(db, current_user.id),
    )
    db.add(user_msg)
    db.commit()

    orchestrator = AgentOrchestrator(db=db, key_pool=key_pool)
    try:
        res = await orchestrator.handle_message_async(
            user_id=current_user.id,
            text=req.message,
            exclude_message_id=user_msg.id,
        )
    except Exception:
        if reserved_shared:
            refund_shared_quota(db, current_user.id)
        raise

    _refund_if_shared_failed(db, current_user.id, reserved_shared, res)
    raw_reply = res["reply"] if isinstance(res, dict) else str(res)
    reply = sanitize_agent_reply(strip_markdown_for_plain_text(raw_reply))
    assistant_msg, tx_summary, telemetry_snap, draft_summary = _persist_assistant_chat_message(
        db=db, user_id=current_user.id, res=res, reply=reply
    )

    safe_thought, safe_traces = _sanitize_thought_and_traces(res)
    return EnrichedChatResponse(
        reply=reply,
        message_id=assistant_msg.id,
        transaction=tx_summary,
        draft=draft_summary,
        telemetry=telemetry_snap,
        traces=safe_traces,
        thought=safe_thought,
    )


@dashboard_router.post("/ai-receipt", response_model=EnrichedChatResponse)
async def ai_receipt_upload(
    file: UploadFile = File(...),
    message: Optional[str] = Form(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    key_pool: RotaryKeyPool = Depends(get_gemini_key_pool),
) -> EnrichedChatResponse:
    """Processes multimodal receipt image uploads via Gemini Vision OCR and persists conversation history."""
    content = await read_upload_bounded(
        file,
        MAX_WEB_RECEIPT_BYTES,
        empty_detail="File gambar kosong.",
        oversized_detail="Ukuran file melebihi batas maksimal 10MB.",
    )
    try:
        clean_bytes, normalized_mime = validate_and_sanitize_image(
            content,
            file.content_type,
            require_declared_mime=True,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    config = get_or_create_platform_config(db)
    if is_muse_model_active(db, current_user.id):
        _check_ai_burst_or_raise(
            db, current_user.id, is_media=True, is_byok=False, config=config
        )
        safe_filename = sanitize_filename(file.filename, default="struk")
        prompt_text = (message or "").strip() or "Foto struk kasir"
        refusal = _run_layer1_guardrail(
            db, current_user.id, message, config.guardrail_mode
        )
        if refusal is not None:
            return _persist_guardrail_refusal(
                db,
                current_user.id,
                prompt_text,
                refusal,
                user_meta={"type": "receipt", "filename": safe_filename},
            )
        reserved_shared = _reserve_quota_if_shared(db, current_user, False, config)
        user_msg = ChatMessage(
            user_id=current_user.id,
            role="user",
            content=prompt_text,
            metadata_json=json.dumps({"type": "receipt", "filename": safe_filename}),
            created_at=_next_chat_timestamp(db, current_user.id),
        )
        db.add(user_msg)
        db.commit()
        try:
            res = await run_muse_bridge(
                db,
                current_user.id,
                kind="receipt",
                text=prompt_text,
                media_bytes=clean_bytes,
                media_mime=normalized_mime,
            )
        except Exception:
            if reserved_shared:
                refund_shared_quota(db, current_user.id)
            raise
        _refund_if_bridge_fallback(db, current_user.id, reserved_shared, res)
        return _bridge_response(db, current_user.id, res)
    is_byok = is_user_using_byok(db, current_user.id)
    _check_ai_burst_or_raise(db, current_user.id, is_media=True, is_byok=is_byok, config=config)

    safe_filename = sanitize_filename(file.filename, default="struk")
    prompt_text = (message or "").strip() or "Foto struk kasir"
    refusal = _run_layer1_guardrail(db, current_user.id, message, config.guardrail_mode)
    if refusal is not None:
        return _persist_guardrail_refusal(
            db,
            current_user.id,
            prompt_text,
            refusal,
            user_meta={"type": "receipt", "filename": safe_filename},
        )

    reserved_shared = _reserve_quota_if_shared(db, current_user, is_byok, config)

    user_msg = ChatMessage(
        user_id=current_user.id,
        role="user",
        content=prompt_text,
        metadata_json=json.dumps({"type": "receipt", "filename": safe_filename}),
        created_at=_next_chat_timestamp(db, current_user.id),
    )
    db.add(user_msg)
    db.commit()

    orchestrator = AgentOrchestrator(db=db, key_pool=key_pool)
    try:
        res = await orchestrator.handle_message_async(
            user_id=current_user.id,
            text=prompt_text,
            image_bytes=clean_bytes,
            mime_type=normalized_mime,
        )
    except Exception:
        if reserved_shared:
            refund_shared_quota(db, current_user.id)
        raise

    _refund_if_shared_failed(db, current_user.id, reserved_shared, res)
    raw_reply = res["reply"] if isinstance(res, dict) else str(res)
    reply = sanitize_agent_reply(strip_markdown_for_plain_text(raw_reply))
    assistant_msg, tx_summary, telemetry_snap, draft_summary = _persist_assistant_chat_message(
        db=db, user_id=current_user.id, res=res, reply=reply
    )

    safe_thought, safe_traces = _sanitize_thought_and_traces(res)
    return EnrichedChatResponse(
        reply=reply,
        message_id=assistant_msg.id,
        transaction=tx_summary,
        draft=draft_summary,
        telemetry=telemetry_snap,
        traces=safe_traces,
        thought=safe_thought,
    )


@dashboard_router.post("/ai-voice", response_model=EnrichedChatResponse)
async def ai_voice_endpoint(
    file: UploadFile = File(...),
    message: Optional[str] = Form(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    key_pool: RotaryKeyPool = Depends(get_gemini_key_pool),
) -> EnrichedChatResponse:
    """Processes voice note uploads via multimodal audio agent and persists conversation history."""
    content = await read_upload_bounded(
        file,
        MAX_WEB_VOICE_BYTES,
        empty_detail="File audio kosong.",
        oversized_detail="Ukuran file audio melebihi batas maksimal 10MB.",
    )
    try:
        normalized_mime = validate_audio_payload(
            content,
            file.content_type,
            require_declared_mime=True,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    config = get_or_create_platform_config(db)
    if is_muse_model_active(db, current_user.id):
        _check_ai_burst_or_raise(
            db, current_user.id, is_media=True, is_byok=False, config=config
        )
        refusal = _run_layer1_guardrail(
            db, current_user.id, message, config.guardrail_mode
        )
        if refusal is not None:
            return _persist_guardrail_refusal(
                db,
                current_user.id,
                (message or "").strip() or "Pesan Suara",
                refusal,
                user_meta={"type": "voice", "transcription": ""},
            )
        caption = (message or "").strip()
        reserved_shared = _reserve_quota_if_shared(db, current_user, False, config)
        user_msg = ChatMessage(
            user_id=current_user.id,
            role="user",
            content=caption or "Pesan Suara",
            metadata_json=json.dumps({"type": "voice", "transcription": ""}),
            created_at=_next_chat_timestamp(db, current_user.id),
        )
        db.add(user_msg)
        db.commit()
        try:
            res = await run_muse_bridge(
                db,
                current_user.id,
                kind="voice",
                text=caption,
                media_bytes=content,
                media_mime=normalized_mime,
            )
        except Exception:
            if reserved_shared:
                refund_shared_quota(db, current_user.id)
            raise
        _refund_if_bridge_fallback(db, current_user.id, reserved_shared, res)
        return _bridge_response(db, current_user.id, res)
    is_byok = is_user_using_byok(db, current_user.id)
    _check_ai_burst_or_raise(db, current_user.id, is_media=True, is_byok=is_byok, config=config)

    refusal = _run_layer1_guardrail(db, current_user.id, message, config.guardrail_mode)
    if refusal is not None:
        return _persist_guardrail_refusal(
            db,
            current_user.id,
            (message or "").strip() or "Pesan Suara",
            refusal,
            user_meta={"type": "voice", "transcription": ""},
        )

    reserved_shared = _reserve_quota_if_shared(db, current_user, is_byok, config)

    orchestrator = AgentOrchestrator(db=db, key_pool=key_pool)
    try:
        result = await orchestrator.handle_voice_async(
            user_id=current_user.id,
            audio_bytes=content,
            caption=(message or "").strip() or None,
            mime_type=normalized_mime,
        )
    except Exception:
        if reserved_shared:
            refund_shared_quota(db, current_user.id)
        raise

    _refund_if_shared_failed(db, current_user.id, reserved_shared, result)
    raw_reply = result.get("reply", "") if isinstance(result, dict) else str(result)
    reply = sanitize_agent_reply(strip_markdown_for_plain_text(raw_reply))
    raw_transcription = result.get("transcription", "") if isinstance(result, dict) else ""
    transcription = sanitize_agent_reply(raw_transcription) if raw_transcription else ""

    user_content = (message or "").strip() or transcription or "Pesan Suara"
    user_msg = ChatMessage(
        user_id=current_user.id,
        role="user",
        content=user_content,
        metadata_json=json.dumps({"type": "voice", "transcription": transcription}),
        created_at=_next_chat_timestamp(db, current_user.id),
    )
    db.add(user_msg)
    db.commit()

    assistant_msg, tx_summary, telemetry_snap, draft_summary = _persist_assistant_chat_message(
        db=db, user_id=current_user.id, res=result, reply=reply
    )
    safe_thought, safe_traces = _sanitize_thought_and_traces(result)

    return EnrichedChatResponse(
        reply=reply,
        message_id=assistant_msg.id,
        transaction=tx_summary,
        draft=draft_summary,
        telemetry=telemetry_snap,
        transcription=transcription,
        traces=safe_traces,
        thought=safe_thought,
    )



class DraftActionResponse(BaseModel):
    draft: DraftSummary
    transaction: Optional[TransactionSummary] = None
    telemetry: Optional[TelemetrySnapshot] = None


@dashboard_router.get("/ai-drafts/pending", response_model=List[DraftSummary])
def get_pending_drafts(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> List[DraftSummary]:
    """Lists AI transaction drafts awaiting explicit user confirmation."""
    from rezekify.services.transaction_drafts import list_pending_drafts, serialize_draft

    return [DraftSummary(**serialize_draft(db, d)) for d in list_pending_drafts(db, current_user.id)]


@dashboard_router.post("/ai-drafts/{draft_id}/confirm", response_model=DraftActionResponse)
def confirm_ai_draft(
    draft_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DraftActionResponse:
    """Confirms a draft into exactly one ledger transaction (idempotent)."""
    from rezekify.services.transaction_drafts import (
        DraftValidationError,
        confirm_draft,
        serialize_draft,
    )

    try:
        draft, tx, balance_after = confirm_draft(db, current_user.id, draft_id)
    except DraftValidationError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    draft_dict = serialize_draft(db, draft)
    tx_summary = TransactionSummary(
        id=tx.id,
        amount=draft.amount,
        account_name=draft_dict.get("account_name"),
        category_name=draft_dict.get("category_name"),
        description=draft.description,
        type=draft.action.upper(),
        account_balance_after=balance_after,
    )
    telemetry_snap = None
    try:
        runway = RunwayService(db).calculate_runway(current_user.id)
        telemetry_snap = TelemetrySnapshot(
            operational_free_cash=runway.operational_free_cash,
            daily_safe_runway=runway.daily_safe_runway,
            days_remaining=runway.days_remaining,
            health_status=runway.health_status,
        )
    except Exception:
        telemetry_snap = None
    return DraftActionResponse(
        draft=DraftSummary(**draft_dict), transaction=tx_summary, telemetry=telemetry_snap
    )


@dashboard_router.post("/ai-drafts/{draft_id}/cancel", response_model=DraftActionResponse)
def cancel_ai_draft(
    draft_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DraftActionResponse:
    """Cancels a pending draft; writes nothing to the ledger (idempotent)."""
    from rezekify.services.transaction_drafts import (
        DraftValidationError,
        cancel_draft,
        serialize_draft,
    )

    try:
        draft = cancel_draft(db, current_user.id, draft_id)
    except DraftValidationError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return DraftActionResponse(draft=DraftSummary(**serialize_draft(db, draft)))


@dashboard_router.post("/simulate-purchase", response_model=SimulatePurchaseResponse)
def simulate_purchase_endpoint(
    req: SimulatePurchaseRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SimulatePurchaseResponse:
    if req.planned_amount <= Decimal("0.00"):
        raise HTTPException(
            status_code=400,
            detail="Nominal belanja harus lebih besar dari 0.",
        )

    sim = RunwayService(db).simulate_purchase(
        user_id=current_user.id,
        planned_amount=req.planned_amount,
    )

    return SimulatePurchaseResponse(
        current_daily_runway=sim.current_daily_runway,
        projected_daily_runway=sim.projected_daily_runway,
        daily_drop_amount=sim.daily_drop_amount,
        is_safe=sim.is_safe,
        advice=sim.advice,
        total_liability_debt=sim.total_liability_debt,
    )




@analytics_router.get("/spending-breakdown", response_model=SpendingBreakdownResponse)
def get_spending_breakdown(
    period: str = Query("daily", pattern="^(daily|monthly|cashflow)$"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns spending analytics for 'daily' (7-day trend vs runway),
    'monthly' (category breakdown for active cycle), or 'cashflow' (net cashflow and savings rate).
    Rejects yearly queries (422) for zero-bloat efficiency."""
    service = RunwayService(db)
    if period == "daily":
        daily_report = service.get_daily_spending_breakdown(user_id=current_user.id, days=7)
        return DailySpendingResponse(
            period="daily",
            daily_safe_runway=daily_report.daily_safe_runway,
            total_spent_in_period=daily_report.total_spent_in_period,
            items=[
                DailySpendingItemModel(
                    date=item.date,
                    day_label=item.day_label,
                    amount=item.amount,
                    safe_runway_threshold=item.safe_runway_threshold,
                    is_over_budget=item.is_over_budget,
                )
                for item in daily_report.items
            ],
        )

    if period == "cashflow":
        cashflow_report = service.get_cashflow_summary(user_id=current_user.id)
        return CashflowSummaryResponse(
            period="cashflow",
            cycle_start_date=cashflow_report.cycle_start_date,
            cycle_end_date=cashflow_report.cycle_end_date,
            total_income=cashflow_report.total_income,
            total_expense=cashflow_report.total_expense,
            net_cashflow=cashflow_report.net_cashflow,
            savings_rate=cashflow_report.savings_rate,
            status=cashflow_report.status,
        )

    monthly_report = service.get_category_spending_breakdown(user_id=current_user.id)
    return MonthlySpendingResponse(
        period="monthly",
        cycle_start_date=monthly_report.cycle_start_date,
        cycle_end_date=monthly_report.cycle_end_date,
        total_spent=monthly_report.total_spent,
        items=[
            CategorySpendingItemModel(
                category_id=item.category_id,
                category_name=item.category_name,
                amount=item.amount,
                percentage=item.percentage,
                color=item.color,
                budget_limit=item.budget_limit,
                budget_spent_pct=item.budget_spent_pct,
                budget_status=item.budget_status,
            )
            for item in monthly_report.items
        ],
    )


@dashboard_router.get("/analytics/cashflow-summary", response_model=CashflowSummaryResponse)
@analytics_router.get("/cashflow-summary", response_model=CashflowSummaryResponse)
def get_cashflow_summary_endpoint(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Calculates active cycle net cashflow, savings rate, and financial health status."""
    report = RunwayService(db).get_cashflow_summary(user_id=current_user.id)
    return CashflowSummaryResponse(
        period="cashflow",
        cycle_start_date=report.cycle_start_date,
        cycle_end_date=report.cycle_end_date,
        total_income=report.total_income,
        total_expense=report.total_expense,
        net_cashflow=report.net_cashflow,
        savings_rate=report.savings_rate,
        status=report.status,
    )
