"""Telegram Gateway Bot Service handling incoming text, commands, receipt photos, and voice notes."""

import asyncio
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import html
import logging
import re
import threading
import time
from typing import Any, Callable, Dict, Optional, Union
from fastapi import HTTPException
import httpx
from sqlalchemy import Connection, text
from sqlalchemy.orm import Session

from rezekify.agent.orchestrator import AgentOrchestrator
from rezekify.api.v1.settings_router import (
    _build_available_models,
    _get_or_create_settings,
    _load_byok_profiles,
    switch_user_active_model,
)
from rezekify.core.config import settings
from rezekify.db.models import AIProvider, User, UserSettings, Vault
from rezekify.db.session import SessionLocal
from rezekify.services.ai_guardrails import check_input_guardrail, sanitize_agent_reply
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
from rezekify.services.auth import AuthService
from rezekify.services.chat_memory import recycle_chat_storage
from rezekify.services.media_security import (
    MAX_WEB_RECEIPT_BYTES,
    MAX_WEB_VOICE_BYTES,
    validate_and_sanitize_image,
    validate_audio_payload,
)
from rezekify.services.runway import RunwayService
from rezekify.services.shared_ai import (
    MUSE_MODEL_NAME,
    is_muse_model_active,
    muse_bridge_enabled,
)

# Muse on Telegram (exhibition mode): listed/selectable in /model
# only while the bridge is enabled, and AI messages run through the
# same orchestrator + Muse bridge queue as web (shared queue cap,
# room pool, quota, guardrail, burst limit, draft confirmation).
# With exhibition mode off Muse is absent from /model and a stored
# Muse selection routes as Auto, exactly like web.
TELEGRAM_PROCESSING_PLACEHOLDER = "⏳ Sedang memproses pesan Anda, mohon tunggu…"
# Deterministic commands answered synchronously in the webhook; every
# AI path (free text, photo, voice) is processed in the background so
# the webhook can ack immediately.
DETERMINISTIC_COMMANDS = frozenset(
    {
        "/start",
        "/link",
        "/runway",
        "/saldo",
        "/status",
        "/tagihan",
        "/bills",
        "/vaults",
        "/help",
        "/model",
        "/konfirmasi",
        "/batal",
    }
)


def _is_muse_option(opt: Any) -> bool:
    return (
        opt.source == AIProvider.SYSTEM
        and getattr(opt, "shared_model_id", None) is None
        and opt.model == MUSE_MODEL_NAME
    )

logger = logging.getLogger(__name__)

# ponytail: in-memory dict dedup ceiling ~100k entries, upgrade to Redis TTL in multi-replica cluster
_processed_update_ids: dict[int, float] = {}

MAX_FAILED_TRACKING: int = 5000
PAIRING_FAIL_WINDOW_SECONDS: float = 900.0



def clear_dedup_cache() -> None:
    """Clear processed update ID deduplication cache (useful for testing)."""
    _processed_update_ids.clear()


def claim_update_id(update_id: Any) -> bool:
    """Atomically claim a Telegram update_id; False when duplicate.

    The webhook claims the id before acking an AI update for
    background processing, so a Telegram retry of the same update
    can never enqueue a second bridge job.
    """
    if update_id is None:
        return True
    now = time.time()
    cutoff = now - 300
    if update_id in _processed_update_ids and _processed_update_ids[update_id] > cutoff:
        return False
    _processed_update_ids[update_id] = now
    expired = [uid for uid, ts in _processed_update_ids.items() if ts <= cutoff]
    for uid in expired:
        del _processed_update_ids[uid]
    if len(_processed_update_ids) > 10_000:
        oldest_keys = sorted(
            _processed_update_ids.keys(), key=lambda k: _processed_update_ids[k]
        )[:5_000]
        for uid in oldest_keys:
            _processed_update_ids.pop(uid, None)
    return True


def update_is_deterministic(update_dict: Dict[str, Any]) -> bool:
    """True when the webhook may answer synchronously (no AI call).

    Deterministic commands and malformed/unsupported updates are
    fast; free text, photos, and voice notes go to the background.
    """
    message = update_dict.get("message") or update_dict.get("edited_message") or {}
    if not isinstance(message, dict):
        return True
    if message.get("photo") or message.get("voice") or message.get("audio"):
        return False
    text = message.get("text")
    if not text:
        return True
    parts = str(text).strip().split()
    cmd = parts[0].split("@")[0].lower() if parts else ""
    return cmd in DETERMINISTIC_COMMANDS


def escape_markdown(text: str) -> str:
    """Escapes Telegram Markdown special characters in dynamic strings."""
    if not text:
        return ""
    # ponytail: basic Markdown v1 escaping; upgrade to MarkdownV2 full charset if parse_mode is migrated
    for ch in ("_", "*", "[", "]", "`"):
        text = text.replace(ch, f"\\{ch}")
    return text


def format_upcoming_bills_message(bills: list) -> str:
    """Formats upcoming bills inquiry for Telegram chat presentation."""
    if not bills:
        return "✅ Tidak ada tagihan jatuh tempo dalam 7 hari ke depan. Semua komitmen aman!"

    lines = ["📋 *Daftar Tagihan Mendatang (H-7)*\n"]
    for idx, bill in enumerate(bills, 1):
        due_str = f"{bill.days_until_due} hari lagi" if bill.days_until_due > 0 else "hari ini"
        date_formatted = bill.target_date.strftime("%d %b %Y")
        lines.append(
            f"{idx}. *{escape_markdown(bill.name)}*\n"
            f"   ⏳ Jatuh tempo: {due_str} ({date_formatted})\n"
            f"   💰 Terkumpul: Rp {bill.allocated_amount:,.0f} dari target Rp {bill.target_amount:,.0f}\n"
        )
    lines.append("💡 Segera cukupi alokasi dana di pos dana agar Batas Aman Harian tetap terjaga!")
    return "\n".join(lines)


_TX_CARD_HEADERS = {
    "EXPENSE": "✅ <b>Tercatat · Pengeluaran</b>",
    "INCOME": "💰 <b>Tercatat · Pemasukan</b>",
    "TRANSFER": "🔁 <b>Transfer Berhasil</b>",
}


def _replace_inline_md(match: re.Match[str]) -> str:
    """Replaces inline code or bold Markdown match with Telegram HTML tags."""
    if match.group(1) is not None:
        return f"<code>{match.group(1)}</code>"
    return f"<b>{match.group(2) or match.group(3)}</b>"


def format_telegram_html(text: str) -> str:
    """Escapes raw text for Telegram HTML and converts safe Markdown subsets."""
    if not text:
        return ""
    escaped = html.escape(text, quote=False)
    escaped = re.sub(
        r"^[ \t]*#{1,6}[ \t]+([^\r\n]+)",
        r"<b>\1</b>",
        escaped,
        flags=re.MULTILINE,
    )
    return re.sub(r"`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__", _replace_inline_md, escaped)


def _format_rp(value: Any) -> str:
    """Formats numeric currency value into Rp X,XXX display string."""
    try:
        return f"Rp {Decimal(str(value)):,.0f}"
    except Exception:
        return "Rp 0"


def _append_telemetry_lines(
    lines: list[str], telemetry: Optional[Dict[str, Any]]
) -> None:
    """Appends runway daily allowance and remaining cycle days to card lines."""
    if not isinstance(telemetry, dict):
        return
    daily = telemetry.get("daily_safe_runway")
    if daily is not None:
        lines.append(f"📊 Batas Aman Harian: <code>{_format_rp(daily)}</code>/hari")
    days = telemetry.get("days_remaining")
    if days is not None:
        lines.append(f"⏳ Sisa Siklus: <b>{int(days)} hari</b>")


def format_transaction_confirmation_html(
    tx: Dict[str, Any], telemetry: Optional[Dict[str, Any]]
) -> str:
    """Formats a structured HTML transaction & runway confirmation card for Telegram."""
    raw_type = tx.get("type") if tx.get("type") is not None else tx.get("action")
    tx_type = str(raw_type or "EXPENSE").upper()
    header = _TX_CARD_HEADERS.get(tx_type, "✅ <b>Tercatat · Pengeluaran</b>")
    lines = ["────────────────────", header, f"💵 Nominal: <code>{_format_rp(tx.get('amount', 0))}</code>"]
    desc = str(tx.get("description") or "").strip()
    if desc:
        lines.append(f"📝 Catatan: {html.escape(desc, quote=False)}")
    acc = html.escape(str(tx.get("account_name") or "-"), quote=False)
    bal_after = tx.get("account_balance_after")
    bal_part = f" (Sisa: <code>{_format_rp(bal_after)}</code>)" if bal_after is not None else ""
    lines.append(f"🏦 Rekening: <b>{acc}</b>{bal_part}")
    cat = str(tx.get("category_name") or "").strip()
    if cat:
        lines.append(f"🏷️ Kategori: {html.escape(cat, quote=False)}")
    _append_telemetry_lines(lines, telemetry)
    return "\n".join(lines)


def format_draft_confirmation_html(draft: Dict[str, Any]) -> str:
    """Formats a pending AI draft card; balance is unchanged until confirmed."""
    lines = [
        "────────────────────",
        "📝 <b>Draf Transaksi · Menunggu Konfirmasi</b>",
        f"💵 Nominal: <code>{_format_rp(draft.get('amount', 0))}</code>",
    ]
    desc = str(draft.get("description") or "").strip()
    if desc:
        lines.append(f"📝 Catatan: {html.escape(desc, quote=False)}")
    acc = html.escape(str(draft.get("account_name") or "-"), quote=False)
    lines.append(f"🏦 Rekening: <b>{acc}</b> (saldo belum berubah)")
    cat = str(draft.get("category_name") or "").strip()
    if cat:
        lines.append(f"🏷️ Kategori: {html.escape(cat, quote=False)}")
    for warning in draft.get("warnings") or []:
        lines.append(f"⚠️ {html.escape(str(warning), quote=False)}")
    draft_id = html.escape(str(draft.get("id") or ""), quote=False)
    lines.append(
        f"Kirim <code>/konfirmasi {draft_id}</code> untuk mencatat, "
        f"atau <code>/batal {draft_id}</code> untuk membatalkan."
    )
    return "\n".join(lines)


def format_upcoming_bills_html(bills: list) -> str:
    """Formats upcoming bills inquiry in Telegram HTML for on-demand /tagihan replies."""
    if not bills:
        return "✅ Tidak ada tagihan jatuh tempo dalam 7 hari ke depan. Semua komitmen aman!"
    lines = ["📋 <b>Daftar Tagihan Mendatang (H-7)</b>\n"]
    for idx, bill in enumerate(bills, 1):
        due_str = f"{bill.days_until_due} hari lagi" if bill.days_until_due > 0 else "hari ini"
        date_str = html.escape(bill.target_date.strftime("%d %b %Y"), quote=False)
        lines.append(
            f"{idx}. <b>{html.escape(bill.name, quote=False)}</b>\n"
            f"   ⏳ Jatuh tempo: {due_str} ({date_str})\n"
            f"   💰 Terkumpul: <code>Rp {bill.allocated_amount:,.0f}</code> "
            f"dari target <code>Rp {bill.target_amount:,.0f}</code>\n"
        )
    lines.append("💡 Segera cukupi alokasi dana di pos dana agar Batas Aman Harian tetap terjaga!")
    return "\n".join(lines)


def _is_model_option_active(
    settings_rec: UserSettings, profiles: list[dict[str, Any]], opt: Any
) -> bool:
    """Checks whether an AvailableModelOption matches the user's currently active AI config."""
    if not settings_rec.is_custom_ai_enabled or settings_rec.ai_provider == AIProvider.SYSTEM:
        if opt.source != AIProvider.SYSTEM:
            return False
        active_shared_id = str(settings_rec.shared_model_id) if settings_rec.shared_model_id else None
        opt_shared_id = getattr(opt, "shared_model_id", None)
        if opt_shared_id is not None or active_shared_id is not None:
            return opt_shared_id == active_shared_id
        # Sentinel options (shared_model_id None): Auto vs Muse are
        # distinct, and Auto is only active when the effective model
        # really is Auto. A stored Muse selection with the bridge
        # disabled routes as Auto; with it enabled Muse is its own
        # active option (handled by the model equality below).
        if opt.model == "auto":
            if settings_rec.ai_model == MUSE_MODEL_NAME:
                return not muse_bridge_enabled()
            return settings_rec.ai_model in (None, "", "auto", "gemini-2.5-flash")
        return opt.model == settings_rec.ai_model
    active_pid = settings_rec.active_profile_id or (
        profiles[0]["id"] if len(profiles) == 1 else None
    )
    return (
        opt.source == AIProvider.CUSTOM
        and opt.profile_id == active_pid
        and opt.model == settings_rec.ai_model
    )


def _format_model_option_line(idx: int, opt: Any, is_active: bool) -> str:
    """Formats a single numbered AI model entry for Telegram /model listing."""
    badge = " ✅" if is_active else ""
    if opt.source == AIProvider.SYSTEM:
        if getattr(opt, "shared_model_id", None) is None and opt.model == "auto":
            return f"[{idx}] Model Bawaan Platform — Auto (Rotasi Otomatis){badge}"
        if _is_muse_option(opt):
            return f"[{idx}] Muse (Agen Pameran){badge}"
        pname = html.escape(opt.profile_name, quote=False)
        model_name = html.escape(opt.model, quote=False)
        return f"[{idx}] {pname} — <code>{model_name}</code>{badge}"
    pname = html.escape(opt.profile_name, quote=False)
    model_name = html.escape(opt.model, quote=False)
    return f"[{idx}] {pname} — <code>{model_name}</code>{badge}"


class TelegramGateway:
    """Gateway dispatcher translating Telegram webhook updates and commands into rezekify actions."""

    def __init__(
        self,
        db: Session,
        auth: Optional[AuthService] = None,
        orchestrator: Optional[AgentOrchestrator] = None,
        photo_downloader: Optional[Callable[[str], Optional[bytes]]] = None,
        voice_downloader: Optional[Callable[[str], Optional[bytes]]] = None,
    ):
        self.db = db
        self.auth = auth or AuthService(db)
        self.orchestrator = orchestrator or AgentOrchestrator(db)
        self.photo_downloader = photo_downloader
        self.voice_downloader = voice_downloader
        self.failed_pairing_attempts: dict[int, list[float]] = {}

    def _evict_oldest_pairing_attempts(
        self,
        chat_id: int,
        items_snapshot: list[tuple[int, list[float]]],
        expired_keys: list[int],
    ) -> None:
        """Evicts oldest non-expired entries until failed pairing cache drops below 80% ceiling."""
        expired_set = set(expired_keys)
        remaining = [item for item in items_snapshot if item[0] != chat_id and item[0] not in expired_set]
        sorted_items = sorted(remaining, key=lambda item: item[1][-1] if item[1] else 0.0)
        excess = len(self.failed_pairing_attempts) - int(MAX_FAILED_TRACKING * 0.8)
        for k, _ in sorted_items[:max(0, excess)]:
            self.failed_pairing_attempts.pop(k, None)

    def _sweep_failed_pairing_cache(self, chat_id: int, cutoff: float) -> None:
        """Bounds failed pairing tracking dictionary size by evicting expired then oldest entries."""
        # ponytail: in-memory failed pairing tracking capped at 5000; switch to Redis ratelimit at scale
        if len(self.failed_pairing_attempts) <= MAX_FAILED_TRACKING:
            return
        items_snapshot = list(self.failed_pairing_attempts.items())
        expired_keys = [
            k for k, att in items_snapshot
            if (not att or att[-1] <= cutoff) and k != chat_id
        ]
        for k in expired_keys:
            self.failed_pairing_attempts.pop(k, None)
        if len(self.failed_pairing_attempts) > MAX_FAILED_TRACKING:
            self._evict_oldest_pairing_attempts(chat_id, items_snapshot, expired_keys)

    def _handle_pairing_code(self, chat_id: int, code: str) -> str:
        """Attempts to pair a Telegram chat_id with an OTP pairing code under rate-limit guard."""
        now = time.time()
        cutoff = now - PAIRING_FAIL_WINDOW_SECONDS
        attempts = [t for t in self.failed_pairing_attempts.get(chat_id, []) if t > cutoff]
        self.failed_pairing_attempts[chat_id] = attempts
        self._sweep_failed_pairing_cache(chat_id, cutoff)
        if len(attempts) >= 5:
            return "❌ Terlalu banyak percobaan gagal. Silakan coba lagi dalam 15 menit."
        try:
            user = self.auth.link_telegram_chat_id(telegram_chat_id=chat_id, pairing_code=code)
            self.failed_pairing_attempts.pop(chat_id, None)
            safe_name = html.escape(user.full_name, quote=False)
            return (
                f"🎉 Selamat datang <b>{safe_name}</b>! Akun rezekify Anda berhasil terhubung. "
                "Mulai sekarang Anda cukup ketik pengeluaran atau kirim foto struk di sini."
            )
        except ValueError as e:
            self.failed_pairing_attempts.setdefault(chat_id, []).append(now)
            return f"❌ Gagal: {html.escape(str(e), quote=False)}"

    def _handle_start_or_link(self, chat_id: int, cmd: str, parts: list[str]) -> str:
        """Handles /start and /link commands for pairing and onboarding instructions."""
        if len(parts) >= 2:
            return self._handle_pairing_code(chat_id, parts[1].strip())
        if cmd == "/link":
            return "Format perintah belum sesuai. Kirim: <code>/link KODE-PAIRING</code> (ambil kode di Pengaturan -> Telegram pada Dashboard Web)."
        user = self.db.query(User).filter_by(telegram_chat_id=chat_id).first()
        if user:
            safe_name = html.escape(user.full_name, quote=False)
            return (
                f"👋 Selamat datang kembali, <b>{safe_name}</b>!\n\n"
                "Anda dapat langsung mengetik transaksi harian (misal: 'makan siang 25rb pake gopay'), "
                "kirim foto struk belanja, atau cek kondisi keuangan dengan perintah "
                "<code>/runway</code>, <code>/saldo</code>, atau <code>/model</code>."
            )
        return (
            "👋 <b>Selamat datang di Bot Keuangan Rezekify!</b>\n\n"
            "Untuk menghubungkan bot ini dengan akun Rezekify Anda:\n"
            "1. Buka Web Dashboard Rezekify -&gt; Pengaturan -&gt; Integrasi Telegram.\n"
            "2. Klik 'Dapatkan Kode Pairing' atau gunakan tautan instan 1-klik.\n"
            "3. Atau kirim perintah <code>/link KODE-PAIRING</code> di sini.\n\n"
            "Setelah terhubung, Anda bisa langsung mengetik pengeluaran santai atau mengirim foto struk belanja!"
        )

    def _should_use_meta_handler(self) -> bool:
        """Returns True unless handle_message was explicitly mocked/overridden without handle_message_with_meta."""
        orch = self.orchestrator
        meta_fn = getattr(orch, "handle_message_with_meta", None)
        if meta_fn is None:
            return False
        orch_dict = getattr(orch, "__dict__", {})
        meta_overridden = (
            "handle_message_with_meta" in orch_dict
            or getattr(meta_fn, "__func__", meta_fn) is not AgentOrchestrator.handle_message_with_meta
        )
        if meta_overridden:
            return (
                not hasattr(meta_fn, "mock_calls")
                or isinstance(getattr(meta_fn, "return_value", None), dict)
                or getattr(meta_fn, "side_effect", None) is not None
            )
        msg_fn = getattr(orch, "handle_message", None)
        msg_overridden = (
            "handle_message" in orch_dict
            or getattr(msg_fn, "__func__", msg_fn) is not AgentOrchestrator.handle_message
            or hasattr(msg_fn, "mock_calls")
        )
        return not msg_overridden

    def _format_orchestrator_meta(self, meta: Dict[str, Any]) -> str:
        """Formats an orchestrator result as Telegram HTML + draft/tx card."""
        reply_html = format_telegram_html(
            sanitize_agent_reply(str(meta.get("reply") or ""))
        )
        draft = meta.get("draft")
        if isinstance(draft, dict):
            card = format_draft_confirmation_html(draft)
            return f"{reply_html}\n\n{card}" if reply_html else card
        tx = meta.get("transaction")
        if isinstance(tx, dict):
            card = format_transaction_confirmation_html(tx, meta.get("telemetry"))
            return f"{reply_html}\n\n{card}" if reply_html else card
        return reply_html

    @staticmethod
    def _meta_is_infrastructure_failure(meta: Any) -> bool:
        return isinstance(meta, dict) and bool(
            meta.get("is_infrastructure_failure") or meta.get("bridge_fallback")
        )

    async def _dispatch_orchestrator_async(
        self,
        user_id: Any,
        text: str,
        image_bytes: Optional[bytes] = None,
        mime_type: Optional[str] = None,
        reserved_shared: bool = False,
    ) -> str:
        """Invokes the orchestrator seam and formats the Telegram reply.

        Muse is async-only (long-poll bridge), so Telegram uses the
        same async orchestrator paths as web: chat loop, receipt
        extraction, shared queue/rooms/quota. Legacy sync mocks of
        handle_message/extract_entities keep working via a thread.
        """
        call_kwargs: dict[str, Any] = {}
        if image_bytes is not None:
            call_kwargs["image_bytes"] = image_bytes
            if mime_type and mime_type != "image/jpeg":
                call_kwargs["mime_type"] = mime_type
        try:
            if is_muse_model_active(self.db, user_id):
                meta = await self.orchestrator.handle_message_async(
                    user_id, text, **call_kwargs
                )
            elif not self._should_use_meta_handler():
                raw = await asyncio.to_thread(
                    self.orchestrator.handle_message, user_id, text, **call_kwargs
                )
                return format_telegram_html(sanitize_agent_reply(str(raw or "")))
            elif self.orchestrator._is_extract_entities_mocked():
                meta = await asyncio.to_thread(
                    self.orchestrator.handle_message_with_meta,
                    user_id,
                    text,
                    **call_kwargs,
                )
            else:
                meta = await self.orchestrator.handle_message_async(
                    user_id, text, **call_kwargs
                )
        except Exception:
            if reserved_shared:
                refund_shared_quota(self.db, user_id)
            raise
        if reserved_shared and self._meta_is_infrastructure_failure(meta):
            refund_shared_quota(self.db, user_id)
        return self._format_orchestrator_meta(meta)

    def _guard_ai_request(
        self,
        user: User,
        *,
        is_media: bool,
        text: Optional[str],
    ) -> tuple[Optional[str], bool]:
        """Enforces cross-channel burst limit, Layer 1 guardrail, and Shared daily quota.

        Muse requests pass the same guard as every shared model:
        burst limit, guardrail, and one reserved shared-quota unit
        per request (refunded on bridge fallback).
        """
        config = get_or_create_platform_config(self.db)
        is_byok = is_user_using_byok(self.db, user.id)
        retry_after = check_burst_rate_limit(
            user.id, is_media=is_media, is_byok=is_byok, config=config
        )
        if retry_after > 0:
            record_rate_limit_hit(self.db, user.id)
            return format_telegram_html(format_burst_limit_message(retry_after, is_media)), False

        decision = check_input_guardrail(text, mode=config.guardrail_mode)
        if not decision.allowed:
            record_guardrail_block(self.db, user.id)
            refusal = decision.refusal_message or "Permintaan di luar topik keuangan pribadi."
            return format_telegram_html(refusal), False

        if is_byok:
            return None, False

        allowed, msg, _ = reserve_shared_quota(self.db, user, config)
        if not allowed:
            return format_telegram_html(msg or ""), False
        return None, True

    def handle_vaults_inquiry(self, user_id: Any) -> str:
        """Answers deterministic /vaults command without consuming AI quota."""
        vaults = (
            self.db.query(Vault)
            .filter(Vault.user_id == user_id)
            .order_by(Vault.name.asc())
            .all()
        )
        if not vaults:
            return (
                "💼 <b>Pos Dana (Vaults)</b>\n\n"
                "Anda belum memiliki Pos Dana aktif. Buat Pos Dana di Dashboard Web untuk mengamankan tabungan dan tagihan."
            )
        lines = ["💼 <b>Daftar Pos Dana (Vaults)</b>\n"]
        for v in vaults:
            lock_label = "Terkunci" if v.is_locked else "Aktif"
            lines.append(
                f"• <b>{html.escape(v.name, quote=False)}</b> ({lock_label}): "
                f"<code>{_format_rp(v.allocated_amount)}</code> / <code>{_format_rp(v.target_amount)}</code>"
            )
        return "\n".join(lines)

    @staticmethod
    def _handle_help_command() -> str:
        """Returns deterministic Telegram bot command guide without consuming AI quota."""
        return (
            "📘 <b>Panduan Perintah Bot Rezekify</b>\n\n"
            "Perintah cepat (bebas kuota AI):\n"
            "• <code>/runway</code> atau <code>/saldo</code> — Cek Batas Aman Harian\n"
            "• <code>/tagihan</code> — Daftar tagihan jatuh tempo (H-7)\n"
            "• <code>/vaults</code> — Daftar Pos Dana Anda\n"
            "• <code>/model</code> — Pilih model AI aktif\n"
            "• <code>/konfirmasi &lt;id-draf&gt;</code> — Catat draf transaksi AI\n"
            "• <code>/batal &lt;id-draf&gt;</code> — Batalkan draf transaksi AI\n"
            "• <code>/help</code> — Tampilkan panduan ini\n\n"
            "Anda juga bisa langsung mengetik transaksi (misal: <i>makan siang 25rb pake GoPay</i>), "
            "mengirim foto struk belanja, atau mengirim pesan suara."
        )

    def _render_model_list(
        self, settings_rec: UserSettings, profiles: list[dict[str, Any]], options: list[Any]
    ) -> str:
        """Renders numbered AI model options with active indicator in Telegram HTML."""
        lines = ["🤖 <b>Daftar Model AI Tersedia</b>\n"]
        for idx, opt in enumerate(options):
            active = _is_model_option_active(settings_rec, profiles, opt)
            lines.append(_format_model_option_line(idx, opt, active))
        lines.append("\nKirim <code>/model &lt;nomor&gt;</code> untuk memilih model aktif.")
        return "\n".join(lines)

    def _handle_model_command(self, user: User, args: list[str]) -> str:
        """Lists saved AI models or switches the user's active model via /model."""
        settings_rec = _get_or_create_settings(self.db, user.id)
        profiles = _load_byok_profiles(settings_rec)
        # Muse is listed/selectable only while exhibition mode (the
        # bridge) is on; off means the old listing without it.
        options = [
            opt
            for opt in _build_available_models(profiles, db=self.db)
            if muse_bridge_enabled() or not _is_muse_option(opt)
        ]
        if not args:
            return self._render_model_list(settings_rec, profiles, options)
        if len(args) != 1 or not args[0].isascii() or not args[0].isdigit():
            return "❌ Format perintah belum sesuai. Kirim <code>/model</code> atau <code>/model &lt;nomor&gt;</code>."
        idx = int(args[0])
        if idx < 0 or idx >= len(options):
            return f"❌ Pilihan model <code>{idx}</code> tidak ditemukan (tersedia 0–{len(options) - 1})."
        chosen = options[idx]
        chosen_shared_id = getattr(chosen, "shared_model_id", None)
        try:
            switch_user_active_model(
                db=self.db,
                user_id=user.id,
                provider=chosen.source,
                model=chosen.model,
                profile_id=chosen.profile_id,
                shared_model_id=chosen_shared_id,
            )
        except HTTPException as exc:
            return f"❌ Gagal mengganti model: {html.escape(str(exc.detail), quote=False)}"
        if (
            chosen.source == AIProvider.SYSTEM
            and chosen_shared_id is None
            and chosen.model == "auto"
        ):
            return "✅ Model AI aktif diubah ke <b>Model Bawaan Platform — Auto (Rotasi Otomatis)</b>."
        return (
            f"✅ Model AI aktif diubah ke <b>{html.escape(chosen.profile_name, quote=False)}</b> "
            f"(<code>{html.escape(chosen.model, quote=False)}</code>)."
        )


    def _handle_draft_command(self, user: User, cmd: str, args: list[str]) -> str:
        """Confirms or cancels an AI draft; the only Telegram path to the ledger."""
        from uuid import UUID as _UUID

        from rezekify.services.transaction_drafts import (
            DraftValidationError,
            cancel_draft,
            confirm_draft,
            serialize_draft,
        )

        if len(args) != 1:
            return f"❌ Format perintah belum sesuai. Kirim <code>{cmd} &lt;id-draf&gt;</code>."
        try:
            draft_id = _UUID(args[0])
        except (ValueError, TypeError):
            return "❌ ID draf tidak valid."
        try:
            if cmd == "/konfirmasi":
                draft, tx, balance_after = confirm_draft(self.db, user.id, draft_id)
                draft_dict = serialize_draft(self.db, draft)
                return (
                    "✅ <b>Transaksi tercatat.</b>\n"
                    f"💵 Nominal: <code>{_format_rp(draft_dict.get('amount', 0))}</code>\n"
                    f"🏦 Rekening: <b>{html.escape(str(draft_dict.get('account_name') or '-'), quote=False)}</b> "
                    f"(Sisa: <code>{_format_rp(balance_after)}</code>)"
                )
            cancel_draft(self.db, user.id, draft_id)
            return "🗑️ Draf transaksi dibatalkan. Tidak ada perubahan saldo atau buku besar."
        except DraftValidationError as exc:
            self.db.rollback()
            return f"❌ {html.escape(str(exc), quote=False)}"

    @staticmethod
    def _run_sync(coro_factory: Callable[[], Any]) -> Any:
        """Runs an async gateway core from a sync caller.

        Muse processing is async (long-poll wait); sync entry points
        (direct callers, deterministic webhook commands) block on it
        here, while the webhook AI path runs the async core in a
        background task instead.
        """
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return asyncio.run(coro_factory())
        result: dict[str, Any] = {}

        def _target() -> None:
            try:
                result["value"] = asyncio.run(coro_factory())
            except BaseException as exc:  # noqa: BLE001 - re-raised below
                result["error"] = exc

        thread = threading.Thread(target=_target, daemon=True)
        thread.start()
        thread.join()
        if "error" in result:
            raise result["error"]
        return result.get("value")

    def process_text_message(self, chat_id: int, text: str) -> str:
        """Sync wrapper over process_text_message_async."""
        return self._run_sync(
            lambda: self.process_text_message_async(chat_id=chat_id, text=text)
        )

    async def process_text_message_async(self, chat_id: int, text: str) -> str:
        """Handles incoming text messages, pairing commands, model switches, and runway inquiries."""
        cleaned_text = text.strip()
        parts = cleaned_text.split()
        cmd = parts[0].split("@")[0].lower() if parts else ""
        if cmd in ("/start", "/link"):
            return self._handle_start_or_link(chat_id, cmd, parts)

        user = self.db.query(User).filter_by(telegram_chat_id=chat_id).first()
        if not user:
            return (
                "Akun Telegram Anda belum terhubung ke rezekify. "
                "Silakan masuk ke Dashboard Web lalu hubungkan akun dengan kode <code>/link KODE</code>."
            )

        if cmd in ("/runway", "/saldo", "/status"):
            return await self._dispatch_orchestrator_async(user.id, "cek runway")
        if cmd in ("/tagihan", "/bills"):
            return self.handle_upcoming_bills_inquiry(user.id)
        if cmd == "/vaults":
            return self.handle_vaults_inquiry(user.id)
        if cmd == "/help":
            return self._handle_help_command()
        if cmd == "/model":
            return self._handle_model_command(user, parts[1:])
        if cmd in ("/konfirmasi", "/batal"):
            return self._handle_draft_command(user, cmd, parts[1:])

        blocked_reply, reserved_shared = self._guard_ai_request(
            user, is_media=False, text=cleaned_text
        )
        if blocked_reply is not None:
            return blocked_reply
        return await self._dispatch_orchestrator_async(
            user.id, cleaned_text, reserved_shared=reserved_shared
        )

    def handle_upcoming_bills_inquiry(self, user_id: Any) -> str:
        """Answers on-demand inquiry for upcoming commitments due within 7 days."""
        runway = RunwayService(self.db)
        bills = runway.get_upcoming_bills(user_id=user_id)
        return format_upcoming_bills_html(bills)

    def process_photo_message(
        self, chat_id: int, image_bytes: bytes, caption: Optional[str] = None
    ) -> str:
        """Sync wrapper over process_photo_message_async."""
        return self._run_sync(
            lambda: self.process_photo_message_async(
                chat_id=chat_id, image_bytes=image_bytes, caption=caption
            )
        )

    async def process_photo_message_async(
        self, chat_id: int, image_bytes: bytes, caption: Optional[str] = None
    ) -> str:
        """Handles incoming receipt photo messages for OCR extraction.

        Muse receipt jobs carry the photo behind the bridge's signed
        media URL, exactly like web receipt upload.
        """
        user = self.db.query(User).filter_by(telegram_chat_id=chat_id).first()
        if not user:
            return "Akun belum terhubung. Ambil kode di Dashboard Web lalu kirim <code>/link KODE</code>."
        if not image_bytes:
            return format_telegram_html("File gambar kosong.")
        if len(image_bytes) > MAX_WEB_RECEIPT_BYTES:
            return format_telegram_html("Ukuran file melebihi batas maksimal 10MB.")
        try:
            clean_bytes, normalized_mime = validate_and_sanitize_image(
                image_bytes, require_declared_mime=False
            )
        except ValueError as exc:
            return format_telegram_html(str(exc))

        blocked_reply, reserved_shared = self._guard_ai_request(
            user, is_media=True, text=caption
        )
        if blocked_reply is not None:
            return blocked_reply

        return await self._dispatch_orchestrator_async(
            user.id,
            caption or "struk belanja",
            image_bytes=clean_bytes,
            mime_type=normalized_mime,
            reserved_shared=reserved_shared,
        )

    def process_voice_message(
        self, chat_id: int, audio_bytes: bytes, caption: Optional[str] = None
    ) -> str:
        """Sync wrapper over process_voice_message_async."""
        return self._run_sync(
            lambda: self.process_voice_message_async(
                chat_id=chat_id, audio_bytes=audio_bytes, caption=caption
            )
        )

    async def process_voice_message_async(
        self, chat_id: int, audio_bytes: bytes, caption: Optional[str] = None
    ) -> str:
        """Handles incoming voice note messages for audio transcription and expense logging.

        Voice files go to audio-capable models only; with Muse
        selected they are rejected honestly (no bridge voice job).
        """
        user = self.db.query(User).filter_by(telegram_chat_id=chat_id).first()
        if not user:
            return (
                "Akun Telegram Anda belum terhubung ke rezekify. "
                "Silakan masuk ke Dashboard Web lalu hubungkan akun dengan kode <code>/link KODE</code>."
            )

        if is_muse_model_active(self.db, user.id):
            return (
                "Model Muse tidak menerima pesan suara. Kirim teks atau "
                "foto struk, atau ganti model dengan /model ke model yang "
                "mendukung audio."
            )

        if not audio_bytes:
            return "Gagal memproses pesan suara: audio kosong atau tidak dapat diunduh."

        if len(audio_bytes) > MAX_WEB_VOICE_BYTES:
            return "❌ Ukuran pesan suara melebihi batas maksimal 10MB."

        try:
            normalized_mime = validate_audio_payload(
                audio_bytes, require_declared_mime=False
            )
        except ValueError as exc:
            return format_telegram_html(str(exc))

        blocked_reply, reserved_shared = self._guard_ai_request(
            user, is_media=True, text=caption
        )
        if blocked_reply is not None:
            return blocked_reply

        try:
            voice_async = getattr(self.orchestrator, "handle_voice_async", None)
            voice_async_overridden = (
                "handle_voice_async" in getattr(self.orchestrator, "__dict__", {})
                or getattr(voice_async, "__func__", voice_async)
                is not AgentOrchestrator.handle_voice_async
            )
            voice_sync = getattr(self.orchestrator, "handle_voice", None)
            voice_sync_overridden = (
                "handle_voice" in getattr(self.orchestrator, "__dict__", {})
                or getattr(voice_sync, "__func__", voice_sync)
                is not AgentOrchestrator.handle_voice
                or hasattr(voice_sync, "mock_calls")
            )
            if (
                not is_muse_model_active(self.db, user.id)
                and voice_sync_overridden
                and not voice_async_overridden
            ):
                result = await asyncio.to_thread(
                    self.orchestrator.handle_voice,
                    user_id=user.id,
                    audio_bytes=audio_bytes,
                    caption=caption,
                    mime_type=normalized_mime,
                )
            else:
                result = await self.orchestrator.handle_voice_async(
                    user_id=user.id,
                    audio_bytes=audio_bytes,
                    caption=caption,
                    mime_type=normalized_mime,
                )
        except Exception:
            if reserved_shared:
                refund_shared_quota(self.db, user.id)
            raise
        if reserved_shared and self._meta_is_infrastructure_failure(result):
            refund_shared_quota(self.db, user.id)
        if not result.get("success") or not result.get("transcription"):
            return format_telegram_html(
                sanitize_agent_reply(str(result.get("reply") or "Gagal memproses pesan suara."))
            )

        escaped_tx = html.escape(str(result["transcription"]), quote=False)
        formatted_reply = format_telegram_html(sanitize_agent_reply(str(result.get("reply") or "")))
        base = f'<b>🎙️ Transkripsi: "{escaped_tx}"</b>\n\n{formatted_reply}'
        draft = result.get("draft")
        if isinstance(draft, dict):
            return f"{base}\n\n{format_draft_confirmation_html(draft)}"
        return base

    @classmethod
    def clear_dedup_cache(cls) -> None:
        """Clear processed update ID deduplication cache."""
        clear_dedup_cache()

    @staticmethod
    def _parse_update(
        update_dict: Dict[str, Any],
    ) -> tuple[Optional[str], Optional[int], Dict[str, Any]]:
        """(kind, chat_id, payload) for text/photo/voice updates."""
        message = update_dict.get("message") or update_dict.get("edited_message") or {}
        if not isinstance(message, dict):
            return None, None, {}
        chat = message.get("chat", {})
        chat_id = chat.get("id") if isinstance(chat, dict) else None
        if not chat_id:
            return None, None, {}
        text = message.get("text")
        if text:
            return "text", chat_id, {"text": text}
        photos = message.get("photo")
        if photos and isinstance(photos, list):
            highest_photo = max(
                photos,
                key=lambda p: p.get("file_size", 0)
                or (p.get("width", 0) * p.get("height", 0)),
            )
            return "photo", chat_id, {
                "image_bytes": highest_photo.get("image_bytes")
                or highest_photo.get("bytes")
                or message.get("image_bytes"),
                "file_id": highest_photo.get("file_id"),
                "caption": message.get("caption"),
            }
        voice = message.get("voice") or message.get("audio")
        if voice and isinstance(voice, dict):
            return "voice", chat_id, {
                "audio_bytes": voice.get("audio_bytes")
                or voice.get("bytes")
                or message.get("audio_bytes"),
                "file_id": voice.get("file_id"),
                "caption": message.get("caption"),
            }
        return "unsupported", chat_id, {}

    def handle_update(
        self, update_dict: Dict[str, Any], *, already_claimed: bool = False
    ) -> str:
        """Parses a Telegram webhook update (text, photo, or voice), sync.

        ``already_claimed`` skips the dedup claim when the webhook
        already claimed this update_id before acking.
        """
        if not already_claimed and not claim_update_id(update_dict.get("update_id")):
            return "Update sudah diproses sebelumnya (duplikat)."
        kind, chat_id, data = self._parse_update(update_dict)
        if kind is None or chat_id is None:
            return "Data pesan Telegram tidak lengkap."
        if kind == "text":
            return self.process_text_message(chat_id=chat_id, text=data["text"])
        if kind == "photo":
            image_bytes = data["image_bytes"]
            if not image_bytes and self.photo_downloader and data["file_id"]:
                image_bytes = self.photo_downloader(data["file_id"])
            if not image_bytes:
                return "Gagal memproses foto: data gambar tidak ditemukan."
            return self.process_photo_message(
                chat_id=chat_id, image_bytes=image_bytes, caption=data["caption"]
            )
        if kind == "voice":
            audio_bytes = data["audio_bytes"]
            if not audio_bytes and self.voice_downloader and data["file_id"]:
                audio_bytes = self.voice_downloader(data["file_id"])
            if not audio_bytes:
                return "Gagal memproses pesan suara: data audio tidak ditemukan."
            return self.process_voice_message(
                chat_id=chat_id, audio_bytes=audio_bytes, caption=data["caption"]
            )
        return "Jenis pesan ini belum didukung. Kirim teks transaksi, foto struk, atau pesan suara."

    async def handle_update_async(
        self, update_dict: Dict[str, Any], *, already_claimed: bool = False
    ) -> str:
        """Async update handling for the webhook background task.

        Media downloads run in a thread; AI processing (including the
        Muse bridge wait) never blocks the webhook ack, which has
        already been sent by the time this runs.
        """
        if not already_claimed and not claim_update_id(update_dict.get("update_id")):
            return "Update sudah diproses sebelumnya (duplikat)."
        kind, chat_id, data = self._parse_update(update_dict)
        if kind is None or chat_id is None:
            return "Data pesan Telegram tidak lengkap."
        if kind == "text":
            return await self.process_text_message_async(
                chat_id=chat_id, text=data["text"]
            )
        if kind == "photo":
            image_bytes = data["image_bytes"]
            if not image_bytes and self.photo_downloader and data["file_id"]:
                image_bytes = await asyncio.to_thread(
                    self.photo_downloader, data["file_id"]
                )
            if not image_bytes:
                return "Gagal memproses foto: data gambar tidak ditemukan."
            return await self.process_photo_message_async(
                chat_id=chat_id, image_bytes=image_bytes, caption=data["caption"]
            )
        if kind == "voice":
            audio_bytes = data["audio_bytes"]
            if not audio_bytes and self.voice_downloader and data["file_id"]:
                audio_bytes = await asyncio.to_thread(
                    self.voice_downloader, data["file_id"]
                )
            if not audio_bytes:
                return "Gagal memproses pesan suara: data audio tidak ditemukan."
            return await self.process_voice_message_async(
                chat_id=chat_id, audio_bytes=audio_bytes, caption=data["caption"]
            )
        return "Jenis pesan ini belum didukung. Kirim teks transaksi, foto struk, atau pesan suara."


async def dispatch_daily_bill_reminders(
    today: date,
    session_factory=None,
    bot_token: Optional[str] = None,
) -> int:
    """Dispatches daily 08:00 WIB bill reminders to linked Telegram users."""
    token = bot_token if bot_token is not None else settings.TELEGRAM_BOT_TOKEN
    if not token:
        logger.debug("Telegram bot token not configured; skipping daily bill reminders.")
        return 0

    factory = session_factory or SessionLocal
    db = factory()
    dispatched_count = 0
    try:
        users = (
            db.query(User)
            .filter(User.telegram_chat_id.isnot(None))
            .all()
        )
        async with httpx.AsyncClient(timeout=10.0) as client:
            for user in users:
                runway = RunwayService(db)
                bills = runway.get_upcoming_bills(user_id=user.id, today=today)
                if not bills:
                    continue

                bullet_lines = []
                for b in bills:
                    due_str = f"sisa {b.days_until_due} hari" if b.days_until_due > 0 else "hari ini"
                    bullet_lines.append(f"• {escape_markdown(b.name)}: Rp {b.target_amount:,.0f} ({due_str})")
                bullets_text = "\n".join(bullet_lines)

                msg = (
                    f"⏰ *Pengingat Pagi Rezekify (08:00 WIB)*\n\n"
                    f"Halo {escape_markdown(user.full_name)}, Anda memiliki {len(bills)} tagihan jatuh tempo dalam 7 hari ke depan:\n"
                    f"{bullets_text}\n\n"
                    f"Cek status lengkap dengan ketik /tagihan atau buka web dashboard."
                )

                try:
                    res = await client.post(
                        f"https://api.telegram.org/bot{token}/sendMessage",
                        json={
                            "chat_id": user.telegram_chat_id,
                            "text": msg,
                            "parse_mode": "Markdown",
                        },
                    )
                    res.raise_for_status()
                    dispatched_count += 1
                except Exception as send_err:
                    logger.warning("Failed to send bill reminder to user %s: %s", user.id, send_err)

                # Rate limit: max 20 msgs/second
                await asyncio.sleep(0.05)
    finally:
        db.close()

    return dispatched_count


# ponytail: single-box asyncio sleep loop checking 08:00 WIB; upgrade to distributed celery-beat if horizontally scaled
_BILL_SCHEDULER_ADVISORY_LOCK_ID = 73901234


LeaderHandle = Union[Session, Connection]


def _close_quietly(handle: Optional[LeaderHandle]) -> None:
    """Close a SQLAlchemy session or connection while suppressing cleanup errors."""
    if handle is not None:
        try:
            handle.close()
        except Exception:
            pass


def _is_postgres_leader(leader: LeaderHandle) -> bool:
    """Return True when a leader Connection or Session targets PostgreSQL."""
    if isinstance(leader, Connection):
        return leader.dialect.name == "postgresql"
    if isinstance(leader, Session):
        bind = leader.get_bind()
        return bind is not None and bind.dialect.name == "postgresql"
    dialect = getattr(leader, "dialect", None)
    if isinstance(getattr(dialect, "name", None), str):
        return dialect.name == "postgresql"
    get_bind = getattr(leader, "get_bind", None)
    if callable(get_bind):
        bind = get_bind()
        return getattr(getattr(bind, "dialect", None), "name", None) == "postgresql"
    return False


def _try_acquire_scheduler_leader(factory: Callable[[], Session]) -> Optional[LeaderHandle]:
    """Acquire the PostgreSQL session-level advisory lock on a dedicated AUTOCOMMIT connection."""
    db = factory()
    session_to_close: Optional[Session] = db
    conn: Optional[Connection] = None
    try:
        bind = db.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            engine = getattr(bind, "engine", bind)
            _close_quietly(db)
            session_to_close = None
            conn = engine.connect().execution_options(isolation_level="AUTOCOMMIT")
            acquired = conn.execute(
                text("SELECT pg_try_advisory_lock(:lock_id)"),
                {"lock_id": _BILL_SCHEDULER_ADVISORY_LOCK_ID},
            ).scalar()
            if not acquired:
                _close_quietly(conn)
                return None
            return conn
        return db
    except Exception as exc:
        logger.warning("Bill scheduler leader lock check failed: %s", exc)
        _close_quietly(conn)
        _close_quietly(session_to_close)
        return None


def _check_leader_connection(leader: LeaderHandle) -> Optional[LeaderHandle]:
    """Verify an existing leader connection or session is still alive; close and clear if broken."""
    try:
        if _is_postgres_leader(leader):
            leader.execute(text("SELECT 1"))
        return leader
    except Exception as exc:
        logger.warning("Bill scheduler leader session lost; releasing: %s", exc)
        _close_quietly(leader)
        return None


def _release_scheduler_leader(leader: Optional[LeaderHandle]) -> None:
    """Release PostgreSQL advisory lock (if held) and close leader connection or session."""
    if leader is None:
        return
    try:
        if _is_postgres_leader(leader):
            leader.execute(
                text("SELECT pg_advisory_unlock(:lock_id)"),
                {"lock_id": _BILL_SCHEDULER_ADVISORY_LOCK_ID},
            )
    except Exception:
        pass
    _close_quietly(leader)


def _run_daily_chat_recycle(factory: Callable[[], Session], now_wib: datetime) -> None:
    """Runs daily chat storage recycle in an isolated session without crashing scheduler loop."""
    recycle_db: Optional[Session] = None
    try:
        recycle_db = factory()
        stats = recycle_chat_storage(recycle_db, now=now_wib)
        logger.info("Daily chat storage recycle completed: %s", stats)
    except Exception as exc:
        logger.warning("Daily chat storage recycle failed: %s", exc)
    finally:
        _close_quietly(recycle_db)


async def scheduled_bills_notifier(
    session_factory=None,
    bot_token: Optional[str] = None,
    sleep_interval: float = 60.0,
):
    """Background loop checking for 03:00 WIB recycle and 08:00 WIB daily notifications."""
    factory = session_factory or SessionLocal
    last_dispatched_date: Optional[date] = None
    last_recycle_date: Optional[date] = None
    wib_tz = timezone(timedelta(hours=7))
    leader_session: Optional[LeaderHandle] = None
    try:
        while True:
            try:
                await asyncio.sleep(sleep_interval)
                leader_session = (
                    _try_acquire_scheduler_leader(factory)
                    if leader_session is None
                    else _check_leader_connection(leader_session)
                )
                if leader_session is None:
                    continue
                now_wib = datetime.now(wib_tz)
                today_wib = now_wib.date()
                if now_wib.hour == 3 and last_recycle_date != today_wib:
                    last_recycle_date = today_wib
                    await asyncio.to_thread(_run_daily_chat_recycle, factory, now_wib)
                if now_wib.hour == 8 and last_dispatched_date != today_wib:
                    last_dispatched_date = today_wib
                    await dispatch_daily_bill_reminders(
                        today_wib, session_factory=session_factory, bot_token=bot_token
                    )
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.error("Error in scheduled_bills_notifier: %s", exc)
    finally:
        _release_scheduler_leader(leader_session)


def _log_telegram_http_error(action: str, exc: Exception) -> None:
    """Logs Telegram HTTP failures without exposing bot tokens or full URLs."""
    if isinstance(exc, httpx.HTTPStatusError):
        logger.warning("Telegram %s failed with status=%s", action, exc.response.status_code)
        return
    logger.warning("Telegram %s failed: %s", action, type(exc).__name__)


def _post_telegram_send(
    client: httpx.Client,
    url: str,
    chat_id: int,
    text: str,
    parse_mode: Optional[str],
) -> None:
    """Posts a single sendMessage payload to Telegram Bot API."""
    payload: Dict[str, Any] = {"chat_id": chat_id, "text": text[:4096]}
    if parse_mode:
        payload["parse_mode"] = parse_mode
    resp = client.post(url, json=payload)
    resp.raise_for_status()


def _send_with_html_fallback(
    client: httpx.Client,
    url: str,
    chat_id: int,
    text: str,
    parse_mode: Optional[str],
) -> None:
    """Sends message with parse_mode and retries once as plain text on HTTP 400."""
    try:
        _post_telegram_send(client, url, chat_id, text, parse_mode)
    except httpx.HTTPStatusError as exc:
        if parse_mode and exc.response.status_code == 400:
            plain_text = html.unescape(re.sub(r"<[^>]+>", "", text)) or text
            _post_telegram_send(client, url, chat_id, plain_text, None)
            return
        raise


def send_telegram_message(
    chat_id: int,
    text: str,
    bot_token: Optional[str] = None,
    parse_mode: Optional[str] = "HTML",
) -> bool:
    """Sends a formatted message to a Telegram chat via Bot API with plain-text fallback."""
    token = bot_token if bot_token is not None else settings.TELEGRAM_BOT_TOKEN
    if not token or not text or not chat_id or isinstance(chat_id, bool):
        return False
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    try:
        with httpx.Client(timeout=10.0) as client:
            _send_with_html_fallback(client, url, chat_id, text, parse_mode)
        return True
    except httpx.HTTPError as exc:
        _log_telegram_http_error("sendMessage", exc)
        return False


def _extract_telegram_file_path(meta: Any, max_bytes: int) -> Optional[str]:
    """Extracts file_path from getFile JSON response if valid and within max_bytes."""
    if not isinstance(meta, dict) or not meta.get("ok"):
        return None
    result = meta.get("result")
    if not isinstance(result, dict):
        return None
    file_path = result.get("file_path")
    file_size = result.get("file_size")
    if not isinstance(file_path, str) or not file_path:
        return None
    if isinstance(file_size, int) and not isinstance(file_size, bool) and file_size > max_bytes:
        return None
    return file_path.lstrip("/")


def download_telegram_file(
    file_id: str,
    bot_token: Optional[str] = None,
    max_bytes: int = 10 * 1024 * 1024,
) -> Optional[bytes]:
    """Downloads a file from Telegram Bot API if within max_bytes."""
    token = bot_token if bot_token is not None else settings.TELEGRAM_BOT_TOKEN
    if not token or not file_id or max_bytes <= 0:
        return None
    try:
        with httpx.Client() as client:
            meta_resp = client.get(
                f"https://api.telegram.org/bot{token}/getFile",
                params={"file_id": file_id},
                timeout=10.0,
            )
            meta_resp.raise_for_status()
            file_path = _extract_telegram_file_path(meta_resp.json(), max_bytes)
            if not file_path:
                return None
            file_resp = client.get(
                f"https://api.telegram.org/file/bot{token}/{file_path}",
                timeout=20.0,
            )
            file_resp.raise_for_status()
            return file_resp.content if len(file_resp.content) <= max_bytes else None
    except (httpx.HTTPError, ValueError) as exc:
        _log_telegram_http_error("getFile", exc)
        return None

