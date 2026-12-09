"""Tests for Copilot sliding-window memory, context budget truncation, overflow handling, and storage recycle."""

import asyncio
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from rezekify.agent.key_pool import RotaryKeyPool
from rezekify.agent.orchestrator import AgentOrchestrator
from rezekify.agent.providers.anthropic_compatible import AnthropicCompatibleAdapter
from rezekify.agent.providers.base import (
    BYOKConfig,
    ContextOverflowError,
    is_context_overflow_message,
)
from rezekify.agent.providers.openai_compatible import OpenAICompatibleAdapter
from rezekify.agent.runtime import ReActAgent, _is_overflow_exception
from rezekify.db.models import (
    Account,
    AccountType,
    Base,
    Category,
    CategoryType,
    ChatMessage,
    EntryType,
    LedgerEntry,
    Transaction,
    User,
    Vault,
    VaultType,
)
from rezekify.services.chat_memory import (
    MAX_HISTORY_CHARS,
    MAX_HISTORY_ITEM_CHARS,
    MAX_MESSAGES_PER_USER,
    MAX_PROMPT_CHARS,
    MAX_TOOL_OBSERVATION_CHARS,
    MESSAGES_RETENTION_DAYS,
    SLIDING_WINDOW_MESSAGES,
    TRACES_RETENTION_DAYS,
    format_conversation_window,
    load_recent_chat_history,
    recycle_chat_storage,
    trim_history_context,
    truncate_tool_observation,
)


def _make_chat_msg(
    user_id,
    role: str,
    content: str,
    created_at: datetime,
    metadata_json: str | None = None,
    transaction_id=None,
) -> ChatMessage:
    return ChatMessage(
        user_id=user_id,
        role=role,
        content=content,
        created_at=created_at,
        metadata_json=metadata_json,
        transaction_id=transaction_id,
    )


def test_chat_memory_constants_locked():
    assert SLIDING_WINDOW_MESSAGES == 8
    assert MAX_HISTORY_ITEM_CHARS == 500
    assert MAX_HISTORY_CHARS == 3_000
    assert MAX_TOOL_OBSERVATION_CHARS == 6_000
    assert MAX_PROMPT_CHARS == 18_000
    assert TRACES_RETENTION_DAYS == 30
    assert MESSAGES_RETENTION_DAYS == 90
    assert MAX_MESSAGES_PER_USER == 500


def test_load_recent_chat_history_window_order_exclude_and_trim(db_session: Session, sample_user: User):
    other_user = User(
        email="other-mem@rezekify.local",
        password_hash="hash",
        full_name="Lain",
    )
    db_session.add(other_user)
    db_session.commit()

    base_time = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
    created = []
    for i in range(12):
        role = "user" if i % 2 == 0 else "assistant"
        body = f"Pesan ke-{i}\n\nbaris baru"
        if i == 10:
            body = "A" * 700 + "\nlanjut"
        m = _make_chat_msg(sample_user.id, role, body, base_time + timedelta(minutes=i))
        db_session.add(m)
        created.append(m)

    # Other user message must never leak
    db_session.add(_make_chat_msg(other_user.id, "user", "rahasia user lain", base_time + timedelta(minutes=20)))
    db_session.commit()

    latest_user_msg = created[-1]
    history = load_recent_chat_history(
        db_session,
        sample_user.id,
        exclude_message_id=latest_user_msg.id,
    )

    # Excluded msg 11 -> loads msgs 3..10 (8 turns) in chronological order
    assert len(history) == 8
    assert history[0]["content"] == "Pesan ke-3 baris baru"
    assert history[-1]["role"] == "user"
    assert len(history[-1]["content"]) <= MAX_HISTORY_ITEM_CHARS
    assert "\n" not in history[0]["content"]
    assert not any("rahasia" in item["content"] for item in history)


def test_format_conversation_window_drops_oldest_turns_and_handles_empty():
    assert format_conversation_window([]) == ""

    history = [
        {"role": "user", "content": "Pertanyaan satu yang cukup panjang " + ("x" * 60)},
        {"role": "assistant", "content": "Jawaban satu yang cukup panjang " + ("y" * 60)},
        {"role": "user", "content": "Pertanyaan dua terbaru"},
        {"role": "assistant", "content": "Jawaban dua terbaru"},
    ]
    formatted = format_conversation_window(history, max_chars=140)
    assert formatted.startswith("[RIWAYAT")
    assert "Pengguna: Pertanyaan dua terbaru" in formatted
    assert "Asisten: Jawaban dua terbaru" in formatted
    assert "Pertanyaan satu" not in formatted
    assert len(formatted) <= 140

    # When even the newest turn cannot fit
    assert format_conversation_window([{"role": "user", "content": "Z" * 200}], max_chars=50) == ""


def test_truncate_tool_observation_shrinks_200_items_keeping_summary():
    small_obs = {"status": "success", "summary": {"total": 50000}, "items": [{"id": 1}]}
    assert truncate_tool_observation(small_obs, max_chars=6_000) == json.dumps(small_obs, default=str)

    huge_items = [
        {"id": f"tx-{i}", "description": f"Belanja item nomor {i} " + ("detail " * 10), "amount": 25000 + i}
        for i in range(200)
    ]
    huge_obs = {
        "status": "success",
        "summary": {"total_amount": 5000000, "transaction_count": 200},
        "groups": [],
        "items": huge_items,
    }
    truncated_str = truncate_tool_observation(huge_obs, max_chars=2_500)
    assert len(truncated_str) <= 2_500
    parsed = json.loads(truncated_str)
    assert parsed["summary"] == {"total_amount": 5000000, "transaction_count": 200}
    assert parsed["truncated"] is True
    assert parsed["total_items"] == 200
    assert 0 < parsed["shown_items"] < 200
    assert len(parsed["items"]) == parsed["shown_items"]

    # Also handles huge "groups" payload
    huge_groups_obs = {
        "status": "success",
        "summary": {"total": 999},
        "groups": [{"key": f"Kat-{i}", "total_amount": 1000 * i, "note": "x" * 120} for i in range(80)],
        "items": [],
    }
    truncated_groups = truncate_tool_observation(huge_groups_obs, max_chars=1_800)
    assert len(truncated_groups) <= 1_800
    parsed_groups = json.loads(truncated_groups)
    assert parsed_groups["truncated"] is True
    assert parsed_groups["total_items"] == 80
    assert parsed_groups["summary"] == {"total": 999}

    # Unstructured giant string falls back cleanly within max_chars
    giant_raw = {"blob": "W" * 10_000}
    truncated_raw = truncate_tool_observation(giant_raw, max_chars=400)
    assert len(truncated_raw) <= 400


def test_trim_history_context_preserves_prompt_and_latest_observation():
    short_ctx = "PENGGUNA: Halo\n\n[TINDAKAN ASISTEN]: cek\n[OBSERVASI DARI tool]: {}"
    assert trim_history_context(short_ctx, max_chars=5_000) == short_ctx

    riwayat = "[RIWAYAT PERCAKAPAN TERKINI]\n" + "\n".join(
        f"Pengguna: Giliran lama ke-{i} " + ("a" * 80) for i in range(10)
    )
    prompt_line = "PENGGUNA: Analisis pengeluaran makan saya bulan ini"
    hop1 = (
        "\n\n[TINDAKAN ASISTEN]: Penalaran: cek awal. Memanggil alat 'get_runway_telemetry'\n"
        "[OBSERVASI DARI get_runway_telemetry]: " + ("X" * 1_200) + "\nSintesis:"
    )
    hop2 = (
        "\n\n[TINDAKAN ASISTEN]: Penalaran: cek detail. Memanggil alat 'query_financial_ledger'\n"
        "[OBSERVASI DARI query_financial_ledger]: {\"summary\": {\"total\": 123456}}\n"
        "Sintesis jawaban akhir yang komprehensif, faktual, dan ramah untuk pengguna berdasarkan observasi di atas:"
    )
    full_ctx = f"{riwayat}\n\n{prompt_line}{hop1}{hop2}"
    trimmed = trim_history_context(full_ctx, max_chars=700)

    assert len(trimmed) <= 700
    assert "PENGGUNA: Analisis pengeluaran makan saya bulan ini" in trimmed
    assert "[OBSERVASI DARI query_financial_ledger]:" in trimmed
    assert "123456" in trimmed


def test_is_context_overflow_message_and_adapter_http_400_413():
    for phrase in (
        "context_length_exceeded",
        "This model's maximum context length is 8192 tokens",
        "Prompt is too long: 150000 tokens > 128000",
        "Too many tokens in request",
        "Input token count exceeds the maximum number of tokens allowed",
        "Please reduce the length of the messages",
        "context window exceeded",
    ):
        assert is_context_overflow_message(phrase) is True
    assert is_context_overflow_message("Bad request format") is False

    openai_adapter = OpenAICompatibleAdapter(
        BYOKConfig(protocol="OPENAI", base_url="https://api.openai.com/v1", model="gpt-4o", api_key="sk")
    )
    req_openai = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
    for status, body in (
        (400, '{"error":{"code":"context_length_exceeded","message":"maximum context length"}}'),
        (413, '{"error":{"message":"Payload too large"}}'),
    ):
        resp = httpx.Response(status_code=status, text=body, request=req_openai)
        with patch("httpx.Client.post", return_value=resp):
            with pytest.raises(ContextOverflowError):
                openai_adapter.process_input("halo")

    anthropic_adapter = AnthropicCompatibleAdapter(
        BYOKConfig(protocol="ANTHROPIC", base_url="https://api.anthropic.com", model="claude-3-5-sonnet", api_key="sk")
    )
    req_ant = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
    for status, body in (
        (400, '{"error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000"}}'),
        (413, "Request entity too large"),
    ):
        resp = httpx.Response(status_code=status, text=body, request=req_ant)
        with patch("httpx.Client.post", return_value=resp):
            with pytest.raises(ContextOverflowError):
                anthropic_adapter.process_input("halo")


def test_react_agent_context_overflow_byok_and_system_paths():
    uid = uuid4()
    # 1. BYOK adapter raises ContextOverflowError -> byok_error reason=context_overflow
    cfg = BYOKConfig(protocol="OPENAI", base_url="https://api.openai.com/v1", model="gpt-4o-mini", api_key="sk")
    byok_agent = ReActAgent(byok=cfg, is_byok=True)
    with patch(
        "rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.process_input",
        side_effect=ContextOverflowError("context_length_exceeded"),
    ):
        res = byok_agent.process_input(user_id=uid, text="halo")
    assert res["action"] == "byok_error"
    assert res["reason"] == "context_overflow"

    # 2. System Gemini overflow with NO Groq pool -> action="context_overflow"
    gem_pool = RotaryKeyPool(keys=["GEM_1"])
    sys_agent_no_groq = ReActAgent(gemini_pool=gem_pool, groq_pool=None)
    gem_client = MagicMock()
    gem_client.models.generate_content.side_effect = Exception("400 The input token count exceeds the maximum")
    with patch.object(gem_pool, "get_gemini_client", return_value=gem_client):
        res_no_groq = sys_agent_no_groq.process_input(user_id=uid, text="panjang")
    assert res_no_groq["action"] == "context_overflow"

    # 3. System Gemini overflow + Groq overflow -> action="context_overflow"
    groq_pool = RotaryKeyPool(keys=["GROQ_1"])
    sys_agent = ReActAgent(gemini_pool=gem_pool, groq_pool=groq_pool)
    groq_client = MagicMock()
    groq_client.chat.completions.create.side_effect = Exception("413 Request too large / reduce the length")
    with patch.object(gem_pool, "get_gemini_client", return_value=gem_client):
        with patch.object(groq_pool, "get_groq_client", return_value=groq_client):
            res_both = sys_agent.process_input(user_id=uid, text="panjang")
    assert res_both["action"] == "context_overflow"

    # 4. System Gemini overflow + Groq succeeds -> clean fallback
    mock_completion = MagicMock()
    mock_choice = MagicMock()
    mock_choice.message.content = '{"action": "expense", "amount": 15000, "account_name": "Cash", "note": "Kopi"}'
    mock_completion.choices = [mock_choice]
    groq_client_ok = MagicMock()
    groq_client_ok.chat.completions.create.return_value = mock_completion
    with patch.object(gem_pool, "get_gemini_client", return_value=gem_client):
        with patch.object(groq_pool, "get_groq_client", return_value=groq_client_ok):
            res_fallback = sys_agent.process_input(user_id=uid, text="kopi 15rb")
    assert res_fallback["action"] == "expense"
    assert res_fallback["amount"] == 15000


@pytest.mark.asyncio
async def test_react_agent_aprocess_input_context_overflow_rest():
    uid = uuid4()
    gem_pool = RotaryKeyPool(keys=["GEM_1"])
    groq_pool = RotaryKeyPool(keys=["GROQ_1"])
    agent = ReActAgent(gemini_pool=gem_pool, groq_pool=groq_pool)

    gem_resp = httpx.Response(
        status_code=400,
        text='{"error":{"message":"The input token count exceeds the maximum number of tokens allowed"}}',
        request=httpx.Request("POST", "https://generativelanguage.googleapis.com/test"),
    )
    groq_resp = httpx.Response(
        status_code=413,
        text='{"error":{"message":"Request too large for model: token limit"}}',
        request=httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions"),
    )

    async def fake_post(self, url, **kwargs):
        return gem_resp if "generativelanguage" in str(url) else groq_resp

    with patch("httpx.AsyncClient.post", new=fake_post):
        res = await agent.aprocess_input(user_id=uid, text="prompt sangat panjang")
    assert res["action"] == "context_overflow"


def test_orchestrator_context_overflow_ux_copy_and_single_system_prompt(db_session: Session, sample_user: User):
    orchestrator = AgentOrchestrator(db=db_session)
    expected_copy = (
        "Permintaan atau data terlalu panjang untuk kapasitas konteks model AI. "
        "Coba persempit rentang tanggal pertanyaan, bersihkan riwayat chat, atau pilih model dengan kapasitas konteks lebih besar."
    )

    res_sys = orchestrator._execute_action(sample_user.id, {"action": "context_overflow"}, "cek")
    assert res_sys["reply"] == expected_copy
    assert res_sys["transaction_id"] is None

    res_byok = orchestrator._execute_action(
        sample_user.id, {"action": "byok_error", "reason": "context_overflow", "detail": "413"}, "cek"
    )
    assert res_byok["reply"] == expected_copy

    # Seed chat history so sliding window appears without duplicated system prompt
    now = datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc)
    m_old = _make_chat_msg(sample_user.id, "user", "Halo sebelumnya", now)
    m_reply = _make_chat_msg(sample_user.id, "assistant", "Halo! Ada yang bisa saya bantu?", now + timedelta(minutes=1))
    m_cur = _make_chat_msg(sample_user.id, "user", "Berapa sisa saldo?", now + timedelta(minutes=2))
    db_session.add_all([m_old, m_reply, m_cur])
    db_session.commit()

    mock_agent = MagicMock(spec=ReActAgent)
    mock_agent.process_input.return_value = {
        "raw": '{"thought": "Siap", "final_response": "Saldo Anda aman."}'
    }
    orch = AgentOrchestrator(db=db_session, agent=mock_agent)
    res = orch.run_autonomous_loop(
        user_id=sample_user.id,
        prompt="Berapa sisa saldo?",
        exclude_message_id=m_cur.id,
    )
    assert res["reply"] == "Saldo Anda aman."
    call_kwargs = mock_agent.process_input.call_args.kwargs
    sent_text = call_kwargs["text"]
    assert "[SITUATIONAL AWARENESS" not in sent_text
    assert "ATURAN MUTLAK: Anda adalah asisten OTONOM" not in sent_text
    assert "Pengguna: Halo sebelumnya" in sent_text
    assert "Asisten: Halo! Ada yang bisa saya bantu?" in sent_text
    assert sent_text.count("Berapa sisa saldo?") == 1
    assert call_kwargs["user_context"] is not None


def test_orchestrator_loop_handles_overflow_and_truncates_tool_observation(db_session: Session, sample_user: User):
    mock_agent = MagicMock(spec=ReActAgent)
    mock_agent.process_input.side_effect = [
        {
            "raw": json.dumps(
                {
                    "thought": "Ambil semua item.",
                    "tool_call": {"name": "query_financial_ledger", "arguments": {"limit": 200}},
                }
            )
        },
        {"action": "context_overflow", "detail": "token limit"},
    ]
    huge_obs = {
        "status": "success",
        "summary": {"total_amount": 1000000},
        "items": [{"id": i, "desc": "Item panjang " + ("z" * 100)} for i in range(200)],
        "groups": [],
    }
    orch = AgentOrchestrator(db=db_session, agent=mock_agent)
    with patch.object(orch.dispatcher, "dispatch", return_value=huge_obs):
        res = orch.run_autonomous_loop(user_id=sample_user.id, prompt="Rangkum semua")

    second_hop_text = mock_agent.process_input.call_args_list[1].kwargs["text"]
    assert len(second_hop_text) <= MAX_PROMPT_CHARS
    assert '"truncated": true' in second_hop_text
    assert '"total_items": 200' in second_hop_text
    assert "terlalu panjang untuk kapasitas konteks model AI" in res["reply"]


@pytest.mark.asyncio
async def test_orchestrator_arun_autonomous_loop_single_prompt_and_overflow(db_session: Session, sample_user: User):
    now = datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc)
    m_prev = _make_chat_msg(sample_user.id, "user", "Kemarin jajan boba", now)
    m_cur = _make_chat_msg(sample_user.id, "user", "Cek kondisi hari ini", now + timedelta(minutes=1))
    db_session.add_all([m_prev, m_cur])
    db_session.commit()

    mock_agent = MagicMock(spec=ReActAgent)
    mock_agent.aprocess_input = AsyncMock(return_value={"action": "context_overflow"})
    orch = AgentOrchestrator(db=db_session, agent=mock_agent)
    res = await orch.arun_autonomous_loop(
        user_id=sample_user.id,
        prompt="Cek kondisi hari ini",
        exclude_message_id=m_cur.id,
    )
    sent_text = mock_agent.aprocess_input.call_args.kwargs["text"]
    assert "[SITUATIONAL AWARENESS" not in sent_text
    assert "Pengguna: Kemarin jajan boba" in sent_text
    assert sent_text.count("Cek kondisi hari ini") == 1
    assert "terlalu panjang untuk kapasitas konteks model AI" in res["reply"]


def test_recycle_chat_storage_tiered_and_preserves_ledger(db_session: Session, sample_user: User):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    cat = Category(user_id=sample_user.id, name="Makan", category_type=CategoryType.EXPENSE)
    vault = Vault(
        user_id=sample_user.id,
        name="Dana Darurat",
        vault_type=VaultType.SAVINGS,
        target_amount=Decimal("5000000.00"),
    )
    db_session.add_all([acc, cat, vault])
    db_session.flush()

    tx = Transaction(user_id=sample_user.id, description="Makan Siang", source_channel="AI_AGENT")
    db_session.add(tx)
    db_session.flush()
    entry = LedgerEntry(
        transaction_id=tx.id,
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=cat.id,
        entry_type=EntryType.CREDIT,
        amount=Decimal("50000.00"),
    )
    db_session.add(entry)

    now = datetime(2026, 12, 9, 3, 0, tzinfo=timezone.utc)

    # 1. Message > 30d (45d) with traces, thought, transaction, telemetry
    msg_45d_rich = _make_chat_msg(
        sample_user.id,
        "assistant",
        "Tercatat makan siang",
        now - timedelta(days=45),
        metadata_json=json.dumps({
            "traces": [{"hop": 1}],
            "thought": "Catat makan",
            "transaction": {"id": str(tx.id), "amount": "50000"},
            "telemetry": {"daily_safe_runway": "40000"},
            "type": "receipt",
            "filename": "struk.jpg",
            "transcription": "makan",
        }),
        transaction_id=tx.id,
    )
    # 2. Message > 30d (40d) with ONLY traces & thought -> metadata_json becomes None
    msg_40d_traces_only = _make_chat_msg(
        sample_user.id,
        "assistant",
        "Analisis saja",
        now - timedelta(days=40),
        metadata_json=json.dumps({"traces": [{"hop": 1}], "thought": "Berpikir"}),
    )
    # 3. Message > 90d (100d) -> deleted
    msg_100d = _make_chat_msg(
        sample_user.id,
        "user",
        "Pesan sangat lama",
        now - timedelta(days=100),
        metadata_json=json.dumps({"traces": [{"hop": 1}]}),
    )
    # 4. Recent message (5d) with traces -> preserved untouched
    msg_5d = _make_chat_msg(
        sample_user.id,
        "assistant",
        "Pesan baru",
        now - timedelta(days=5),
        metadata_json=json.dumps({"traces": [{"hop": 1}], "thought": "Masih baru"}),
    )
    db_session.add_all([msg_45d_rich, msg_40d_traces_only, msg_100d, msg_5d])

    # 5. Add 502 more recent messages for sample_user (total surviving recent + >30d = 505 -> cap 500 prunes 5 oldest)
    other_user = User(email="other-cap@rezekify.local", password_hash="h", full_name="Other")
    db_session.add(other_user)
    db_session.flush()
    other_msg = _make_chat_msg(other_user.id, "user", "Pesan user 2", now - timedelta(days=2))
    db_session.add(other_msg)

    for i in range(502):
        db_session.add(
            _make_chat_msg(
                sample_user.id,
                "user",
                f"Recent {i}",
                now - timedelta(days=10) + timedelta(seconds=i),
            )
        )
    db_session.commit()

    stats = recycle_chat_storage(db_session, now=now)
    assert stats["expired_deleted"] == 1
    assert stats["stripped_traces"] == 2
    assert stats["capped_deleted"] == 5

    # Check surviving count for sample_user == 500, other_user untouched
    assert db_session.query(ChatMessage).filter_by(user_id=sample_user.id).count() == 500
    assert db_session.query(ChatMessage).filter_by(user_id=other_user.id).count() == 1

    # Verify ledger tables 100% untouched
    assert db_session.query(Transaction).filter_by(id=tx.id).count() == 1
    assert db_session.query(LedgerEntry).filter_by(id=entry.id).count() == 1
    assert db_session.query(Account).filter_by(id=acc.id).count() == 1
    assert db_session.query(Vault).filter_by(id=vault.id).count() == 1

    # Verify recent 5d message still keeps traces
    db_session.refresh(msg_5d)
    assert "traces" in json.loads(msg_5d.metadata_json)


def test_recycle_chat_storage_strips_traces_when_surviving_under_cap(db_session: Session, sample_user: User):
    now = datetime(2026, 12, 9, 3, 0, tzinfo=timezone.utc)
    m1 = _make_chat_msg(
        sample_user.id,
        "assistant",
        "Transaksi",
        now - timedelta(days=45),
        metadata_json=json.dumps({
            "traces": [{"hop": 1}],
            "thought": "Pikir",
            "transaction": {"id": "tx-1"},
            "telemetry": {"daily_safe_runway": "50000"},
            "type": "voice",
            "transcription": "beli kopi",
            "filename": "v.ogg",
        }),
    )
    m2 = _make_chat_msg(
        sample_user.id,
        "assistant",
        "Trace only",
        now - timedelta(days=35),
        metadata_json=json.dumps({"traces": [{"hop": 1}], "thought": "Hilang"}),
    )
    db_session.add_all([m1, m2])
    db_session.commit()

    stats = recycle_chat_storage(db_session, now=now)
    assert stats == {"stripped_traces": 2, "expired_deleted": 0, "capped_deleted": 0}

    db_session.refresh(m1)
    db_session.refresh(m2)
    meta1 = json.loads(m1.metadata_json)
    assert "traces" not in meta1
    assert "thought" not in meta1
    assert meta1["transaction"] == {"id": "tx-1"}
    assert meta1["telemetry"] == {"daily_safe_runway": "50000"}
    assert meta1["type"] == "voice"
    assert meta1["transcription"] == "beli kopi"
    assert meta1["filename"] == "v.ogg"
    assert m2.metadata_json is None


@pytest.mark.asyncio
async def test_scheduled_bills_notifier_triggers_recycle_at_0300_wib_and_recovers_errors():
    from rezekify.gateway.telegram_bot import scheduled_bills_notifier

    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    wib_tz = timezone(timedelta(hours=7))
    now_0300 = datetime(2026, 12, 9, 3, 15, 0, tzinfo=wib_tz)

    sleep_count = 0

    async def fake_sleep(_seconds):
        nonlocal sleep_count
        sleep_count += 1
        if sleep_count >= 3:
            raise asyncio.CancelledError()

    mock_recycle = MagicMock(
        side_effect=[RuntimeError("transient error"), {"stripped_traces": 0, "expired_deleted": 0, "capped_deleted": 0}]
    )

    with patch("rezekify.gateway.telegram_bot.recycle_chat_storage", mock_recycle):
        with patch("rezekify.gateway.telegram_bot.asyncio.sleep", side_effect=fake_sleep):
            with patch("rezekify.gateway.telegram_bot.datetime") as mock_dt:
                mock_dt.now.return_value = now_0300
                task = asyncio.create_task(
                    scheduled_bills_notifier(
                        session_factory=factory,
                        bot_token="test_token",
                        sleep_interval=0.01,
                    )
                )
                await asyncio.gather(task, return_exceptions=True)

    # Deduplicated on same WIB day -> ran once despite transient error without crashing loop
    assert mock_recycle.call_count == 1
    assert sleep_count == 3
    engine.dispose()


def test_recycle_chat_storage_normalizes_non_utc_aware_now_on_sqlite(db_session: Session, sample_user: User):
    utc_now = datetime(2026, 12, 9, 0, 0, 0, tzinfo=timezone.utc)
    wib_now = utc_now.astimezone(timezone(timedelta(hours=7)))  # 2026-12-09 07:00:00+07:00 (same instant)

    # Boundary timestamps in UTC:
    # 29d 22h old -> must NOT be stripped (within 30d UTC cutoff)
    msg_keep_traces = _make_chat_msg(
        sample_user.id,
        "assistant",
        "Keep traces",
        utc_now - timedelta(days=30) + timedelta(hours=2),
        metadata_json=json.dumps({"traces": [{"hop": 1}], "thought": "Keep"}),
    )
    # 30d 1m old -> MUST be stripped
    msg_strip_traces = _make_chat_msg(
        sample_user.id,
        "assistant",
        "Strip traces",
        utc_now - timedelta(days=30, minutes=1),
        metadata_json=json.dumps({"traces": [{"hop": 1}], "transaction": {"id": "tx-b"}}),
    )
    # 89d 22h old -> must NOT be deleted (within 90d UTC cutoff)
    msg_keep_row = _make_chat_msg(
        sample_user.id,
        "user",
        "Keep row",
        utc_now - timedelta(days=90) + timedelta(hours=2),
    )
    # 90d 1m old -> MUST be deleted
    msg_delete_row = _make_chat_msg(
        sample_user.id,
        "user",
        "Delete row",
        utc_now - timedelta(days=90, minutes=1),
    )
    db_session.add_all([msg_keep_traces, msg_strip_traces, msg_keep_row, msg_delete_row])
    db_session.commit()
    keep_row_id = msg_keep_row.id
    delete_row_id = msg_delete_row.id

    stats = recycle_chat_storage(db_session, now=wib_now)
    assert stats == {"stripped_traces": 1, "expired_deleted": 1, "capped_deleted": 0}

    db_session.refresh(msg_keep_traces)
    db_session.refresh(msg_strip_traces)
    assert "traces" in json.loads(msg_keep_traces.metadata_json)
    assert json.loads(msg_strip_traces.metadata_json) == {"transaction": {"id": "tx-b"}}
    assert db_session.query(ChatMessage).filter_by(id=keep_row_id).count() == 1
    assert db_session.query(ChatMessage).filter_by(id=delete_row_id).count() == 0


def test_is_overflow_exception_uses_word_boundary_for_413():
    assert _is_overflow_exception(RuntimeError("HTTP 413 Payload Too Large")) is True
    assert _is_overflow_exception(RuntimeError("Request failed with trace id 14130")) is False

