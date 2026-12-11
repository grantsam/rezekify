"""Tests for AgentOrchestrator translating extracted intents into deterministic ledger transactions."""

from decimal import Decimal
import json
from unittest.mock import AsyncMock, MagicMock, patch
import pytest

from rezekify.agent.orchestrator import AgentOrchestrator
from rezekify.core.crypto import encrypt_key
from rezekify.db.models import (
    Account,
    AccountType,
    AIProtocol,
    AIProvider,
    Category,
    CategoryType,
    Transaction,
    UserSettings,
)


def _seed_categories(db_session, user_id, *specs):
    for name, cat_type in specs:
        db_session.add(Category(user_id=user_id, name=name, category_type=cat_type))
    db_session.commit()


def test_agent_parses_natural_language_and_records_expense(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("100000.00"),
    )
    db_session.add(acc)
    db_session.commit()
    _seed_categories(db_session, sample_user.id, ("Makanan", CategoryType.EXPENSE))

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={
            "action": "expense",
            "amount": 25000,
            "account_name": "GoPay",
            "category_name": "Makanan",
            "note": "Kopi Susu",
        }
    )

    reply = orchestrator.handle_message(
        user_id=sample_user.id, text="tadi beli kopi susu 25rb pake gopay"
    )
    db_session.refresh(acc)

    # Draft only: balance unchanged until user confirmation
    assert acc.current_balance == Decimal("100000.00")
    assert "Draf transaksi" in reply
    assert "Rp 25,000" in reply
    assert "Kopi Susu" in reply
    assert "belum berubah" in reply


def test_agent_queries_runway_telemetry(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("700000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(return_value={"action": "query_runway"})

    reply = orchestrator.handle_message(user_id=sample_user.id, text="cek runway hari ini")
    assert "Status Keuangan Rezekify" in reply
    assert "Saldo Bebas Operasional: Rp 700,000" in reply
    assert "Jatah Aman Belanja Hari Ini" in reply
    assert any(s in reply for s in ["HEALTHY", "WARNING", "CRITICAL"])


def test_agent_parses_income(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    db_session.add(acc)
    db_session.commit()
    _seed_categories(db_session, sample_user.id, ("Freelance", CategoryType.INCOME))

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={
            "action": "income",
            "amount": 500000,
            "account_name": "BCA",
            "category_name": "Freelance",
            "note": "Proyek Web",
        }
    )

    reply = orchestrator.handle_message(user_id=sample_user.id, text="dapat transferan proyek 500rb bca")
    db_session.refresh(acc)

    assert acc.current_balance == Decimal("500000.00")
    assert "Draf transaksi" in reply
    assert "Rp 500,000" in reply


def test_agent_parses_transfer(db_session, sample_user):
    acc_bca = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    acc_gopay = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("50000.00"),
    )
    db_session.add_all([acc_bca, acc_gopay])
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={
            "action": "transfer",
            "amount": 100000,
            "from_account": "BCA",
            "to_account": "GoPay",
            "note": "Top up GoPay",
        }
    )

    reply = orchestrator.handle_message(user_id=sample_user.id, text="transfer 100rb dari bca ke gopay")
    db_session.refresh(acc_bca)
    db_session.refresh(acc_gopay)

    assert acc_bca.current_balance == Decimal("500000.00")
    assert acc_gopay.current_balance == Decimal("50000.00")
    assert "Draf transaksi" in reply


def test_agent_fallback_to_highest_balance_account(db_session, sample_user):
    acc1 = Account(user_id=sample_user.id, name="Cash", account_type=AccountType.CASH, current_balance=Decimal("20000.00"))
    acc2 = Account(user_id=sample_user.id, name="BCA", account_type=AccountType.BANK, current_balance=Decimal("500000.00"))
    db_session.add_all([acc1, acc2])
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)
    resolved = orchestrator._resolve_account(user_id=sample_user.id, account_name="UnknownAccount")
    assert resolved.id == acc2.id
    assert resolved.name == "BCA"


def test_agent_extract_entities_delegates_to_react_agent(db_session, sample_user):
    mock_agent = MagicMock()
    mock_agent.process_input.return_value = {
        "action": "expense",
        "amount": 15000,
        "note": "Roti",
    }
    orchestrator = AgentOrchestrator(db=db_session, agent=mock_agent)
    res = orchestrator.extract_entities(text="beli roti 15rb", user_id=sample_user.id)

    mock_agent.process_input.assert_called_once_with(
        user_id=sample_user.id, text="beli roti 15rb", image_bytes=None, mime_type="image/jpeg"
    )
    assert res["amount"] == 15000


def test_agent_query_runway_includes_upcoming_bills(db_session, sample_user):
    from datetime import timedelta
    from rezekify.core.timezone import app_today
    from rezekify.db.models import Vault, VaultType

    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    # Add bill due in 3 days
    bill = Vault(
        user_id=sample_user.id,
        name="Kost Bulanan",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("800000.00"),
        allocated_amount=Decimal("200000.00"),
        target_date=app_today() + timedelta(days=3),
    )
    db_session.add_all([acc, bill])
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(return_value={"action": "query_runway"})

    reply = orchestrator.handle_message(user_id=sample_user.id, text="cek runway")
    assert "Tagihan Mendatang (H-7):" in reply
    assert "Kost Bulanan" in reply
    assert "800,000" in reply
    assert "sisa 3 hari" in reply


def test_agent_handles_unknown_action(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(return_value={"action": "unknown"})
    reply = orchestrator.handle_message(user_id=sample_user.id, text="halo apa kabar")
    assert "Saya siap membantu mencatat pengeluaran" in reply


def test_agent_expense_no_account_fails_gracefully(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={"action": "expense", "amount": 10000}
    )
    reply = orchestrator.handle_message(user_id=sample_user.id, text="jajan 10rb")
    assert "Akun sumber wajib disebutkan" in reply
    assert "tidak ditebak" in reply


def test_agent_handle_message_with_receipt_image(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("100000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    _seed_categories(db_session, sample_user.id, ("Makanan", CategoryType.EXPENSE))
    mock_agent = MagicMock()
    orchestrator = AgentOrchestrator(db=db_session, agent=mock_agent)

    mock_agent.process_input.return_value = {
        "action": "expense",
        "amount": 45000,
        "account_name": "BCA",
        "category_name": "Makanan",
        "note": "Makan Padang",
    }
    reply = orchestrator.handle_message(
        user_id=sample_user.id,
        text="struk belanja",
        image_bytes=b"fake_image_bytes",
    )
    mock_agent.process_input.assert_called_once_with(
        user_id=sample_user.id,
        text="struk belanja",
        image_bytes=b"fake_image_bytes",
        mime_type="image/jpeg",
    )
    assert "Draf transaksi" in reply
    assert "Rp 45,000" in reply
    assert "Makan Padang" in reply

    db_session.refresh(acc)
    assert acc.current_balance == Decimal("100000.00")


def test_orchestrator_handle_voice_success(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("100000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    _seed_categories(db_session, sample_user.id, ("Makanan", CategoryType.EXPENSE))
    mock_agent = MagicMock()
    mock_agent.process_audio.return_value = {
        "transcription": "makan bakso 25rb pake gopay",
        "action": "expense",
        "amount": 25000,
        "account_name": "GoPay",
        "category_name": "Makanan",
        "note": "Bakso",
    }
    orchestrator = AgentOrchestrator(db=db_session, agent=mock_agent)

    result = orchestrator.handle_voice(
        user_id=sample_user.id,
        audio_bytes=b"sample_webm_bytes",
        mime_type="audio/webm",
    )
    assert result["success"] is True
    assert result["transcription"] == "makan bakso 25rb pake gopay"
    assert "Rp 25,000" in result["reply"]
    mock_agent.process_audio.assert_called_once_with(
        audio_bytes=b"sample_webm_bytes",
        mime_type="audio/webm",
        text_context=None,
    )

    assert result["draft"] is not None
    assert result["transaction"] is None
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("100000.00")


def test_orchestrator_handle_voice_silent_audio(db_session, sample_user):
    mock_agent = MagicMock()
    mock_agent.process_audio.return_value = {"action": "unknown", "transcription": ""}
    orchestrator = AgentOrchestrator(db=db_session, agent=mock_agent)

    result = orchestrator.handle_voice(user_id=sample_user.id, audio_bytes=b"silent_webm")
    assert result["success"] is False
    assert result["transcription"] == ""
    assert "Suara tidak terdengar jelas" in result["reply"]


def test_orchestrator_handle_voice_oversized_audio(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    oversized = b"0" * (10 * 1024 * 1024 + 1)
    result = orchestrator.handle_voice(user_id=sample_user.id, audio_bytes=oversized)
    assert result["success"] is False
    assert "10MB" in result["reply"]


def test_orchestrator_handle_voice_with_caption(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("200000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    _seed_categories(db_session, sample_user.id, ("Transport", CategoryType.EXPENSE))
    mock_agent = MagicMock()
    mock_agent.process_audio.return_value = {
        "transcription": "isi bensin 50rb",
        "action": "expense",
        "amount": 50000,
        "account_name": "BCA",
        "category_name": "Transport",
        "note": "Bensin Motor",
    }
    orchestrator = AgentOrchestrator(db=db_session, agent=mock_agent)

    result = orchestrator.handle_voice(
        user_id=sample_user.id,
        audio_bytes=b"voice_bytes",
        caption="bensin motor",
        mime_type="audio/ogg",
    )
    assert result["success"] is True
    assert result["transcription"] == "isi bensin 50rb"
    assert "Rp 50,000" in result["reply"]
    mock_agent.process_audio.assert_called_once_with(
        audio_bytes=b"voice_bytes",
        mime_type="audio/ogg",
        text_context="bensin motor",
    )


def test_orchestrator_handle_voice_without_agent(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session, agent=None)
    result = orchestrator.handle_voice(user_id=sample_user.id, audio_bytes=b"audio_bytes")
    assert result["success"] is False
    assert "Layanan AI belum terkonfigurasi" in result["reply"]


def test_agent_orchestrator_rolls_back_if_runway_calculation_fails(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("100000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    _seed_categories(db_session, sample_user.id, ("Makanan", CategoryType.EXPENSE))
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={
            "action": "expense",
            "amount": 25000,
            "account_name": "GoPay",
            "category_name": "Makanan",
            "note": "Beli Makan",
        }
    )

    with patch.object(
        orchestrator.runway,
        "calculate_runway",
        side_effect=RuntimeError("Runway calculation failed"),
    ):
        reply = orchestrator.handle_message(sample_user.id, "beli makan 25000")

    # Telemetry failure must not corrupt anything: draft pending, ledger empty
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("100000.00")
    assert db_session.query(Transaction).filter_by(user_id=sample_user.id).count() == 0
    assert "Draf transaksi" in reply


def test_resolve_agent_uses_system_pool_when_byok_disabled(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    agent, is_custom = orchestrator._resolve_agent_for_user(sample_user.id)
    assert is_custom is False
    assert agent == orchestrator.agent


def test_resolve_agent_instantiates_byok_openai_agent(db_session, sample_user):
    from rezekify.db.models import AIProtocol

    settings = UserSettings(
        user_id=sample_user.id,
        ai_provider=AIProvider.CUSTOM,
        ai_protocol=AIProtocol.OPENAI,
        ai_base_url="https://api.openai.com/v1",
        ai_model="gpt-4o-mini",
        encrypted_api_key=encrypt_key("sk-custom-openai"),
        is_custom_ai_enabled=True,
    )
    db_session.add(settings)
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)
    agent, is_custom = orchestrator._resolve_agent_for_user(sample_user.id)
    assert is_custom is True
    assert agent is not None
    assert agent.is_byok is True
    assert agent.byok.protocol == "OPENAI"
    assert agent.byok.base_url == "https://api.openai.com/v1"
    assert agent.byok.model == "gpt-4o-mini"
    assert agent.byok.api_key == "sk-custom-openai"


def test_resolve_agent_instantiates_byok_anthropic_agent(db_session, sample_user):
    from rezekify.db.models import AIProtocol

    settings = UserSettings(
        user_id=sample_user.id,
        ai_provider=AIProvider.CUSTOM,
        ai_protocol=AIProtocol.ANTHROPIC,
        ai_base_url="https://api.anthropic.com",
        ai_model="claude-3-5-sonnet-latest",
        encrypted_api_key=encrypt_key("sk-ant-custom"),
        is_custom_ai_enabled=True,
    )
    db_session.add(settings)
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)
    agent, is_custom = orchestrator._resolve_agent_for_user(sample_user.id)
    assert is_custom is True
    assert agent.byok.protocol == "ANTHROPIC"
    assert agent.byok.api_key == "sk-ant-custom"


def test_execute_action_byok_unsupported_capability_message(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    res = orchestrator._execute_action(
        sample_user.id, {"action": "byok_error", "reason": "unsupported_capability"}, "voice"
    )
    reply = res["reply"] if isinstance(res, dict) else res
    assert "tidak mendukung" in reply.lower()


def test_handle_message_byok_401_error_feedback(db_session, sample_user):
    settings = UserSettings(
        user_id=sample_user.id,
        ai_provider=AIProvider.CUSTOM,
        ai_protocol=AIProtocol.OPENAI,
        ai_base_url="https://api.openai.com/v1",
        ai_model="gpt-4o-mini",
        encrypted_api_key=encrypt_key("revoked-key"),
        is_custom_ai_enabled=True,
    )
    db_session.add(settings)
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={"action": "byok_error", "status_code": 401}
    )

    reply = orchestrator.handle_message(user_id=sample_user.id, text="beli pulsa 50rb")
    assert "Kunci API AI kustom Anda tidak valid" in reply


def test_handle_message_byok_429_error_feedback(db_session, sample_user):
    settings = UserSettings(
        user_id=sample_user.id,
        ai_provider=AIProvider.CUSTOM,
        ai_protocol=AIProtocol.OPENAI,
        ai_base_url="https://api.openai.com/v1",
        ai_model="gpt-4o-mini",
        encrypted_api_key=encrypt_key("rate-limited-key"),
        is_custom_ai_enabled=True,
    )
    db_session.add(settings)
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={"action": "byok_error", "status_code": 429}
    )

    reply = orchestrator.handle_message(user_id=sample_user.id, text="beli pulsa 50rb")
    assert "Kuota kunci API AI kustom Anda telah habis" in reply


def test_handle_message_byok_timeout_error_feedback(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={
            "action": "byok_error",
            "reason": "timeout",
            "model": "deepseek-chat",
            "detail": "HTTP 504 Gateway Timeout / Service Unavailable",
        }
    )
    reply = orchestrator.handle_message(user_id=sample_user.id, text="struk", image_bytes=b"bytes")
    assert "deepseek-chat" in reply
    assert "batas waktu tunggu (Timeout/504)" in reply
    assert "Silakan gunakan model yang mendukung vision atau gunakan input teks." in reply


def test_handle_message_byok_unsupported_capability_with_detail(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={
            "action": "byok_error",
            "reason": "unsupported_capability",
            "detail": "Model 'deepseek-chat' tidak mendukung input gambar/vision.",
        }
    )
    reply = orchestrator.handle_message(user_id=sample_user.id, text="struk", image_bytes=b"bytes")
    assert "Model 'deepseek-chat' tidak mendukung input gambar/vision." in reply


def test_handle_message_byok_provider_error_with_vision_detail(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={
            "action": "byok_error",
            "status_code": 400,
            "detail": "image input is unsupported",
            "model": "my-text-model",
        }
    )
    reply = orchestrator.handle_message(user_id=sample_user.id, text="struk", image_bytes=b"bytes")
    assert "my-text-model" in reply
    assert "tidak mendukung input gambar/vision" in reply
    assert "gpt-4o" in reply


def test_orchestrator_preserves_conversational_raw_reply(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={"action": "unknown", "raw": "Halo! Ada yang bisa saya bantu hari ini?"}
    )
    reply = orchestrator.handle_message(user_id=sample_user.id, text="halo apa kabar")
    assert reply == "Halo! Ada yang bisa saya bantu hari ini?"


def test_orchestrator_preserves_conversational_message_reply(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={"action": "unknown", "message": "Selamat pagi! Silakan catat keuanganmu."}
    )
    reply = orchestrator.handle_message(user_id=sample_user.id, text="pagi")
    assert reply == "Selamat pagi! Silakan catat keuanganmu."


def test_orchestrator_ignores_json_raw_reply_and_uses_default(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={"action": "unknown", "raw": '{"unparsed": "data"}'}
    )
    reply = orchestrator.handle_message(user_id=sample_user.id, text="random")
    assert "Saya siap membantu mencatat pengeluaran" in reply


def test_handle_message_byok_generic_provider_error(db_session, sample_user):
    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities = MagicMock(
        return_value={
            "action": "byok_error",
            "status_code": 500,
            "detail": "Internal server crash",
            "model": "custom-model",
        }
    )
    reply = orchestrator.handle_message(user_id=sample_user.id, text="test")
    assert "HTTP 500" in reply
    assert "Terjadi kendala pada endpoint AI kustom Anda" in reply



def test_resolve_or_create_category_sanitizes_wildcards(db_session):
    from uuid import uuid4
    from rezekify.db.models import Category, CategoryType, User

    user = User(
        email=f"wildcard-{uuid4().hex[:8]}@rezekify.local",
        password_hash="dummyhash",
        full_name="Wildcard Tester",
    )
    db_session.add(user)
    db_session.flush()

    # Pre-seed an unrelated category for this user
    existing_cat = Category(
        user_id=user.id,
        name="Makanan Ringan",
        category_type=CategoryType.EXPENSE,
    )
    db_session.add(existing_cat)
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)

    # Input consisting only of wildcard characters '%'
    resolved = orchestrator._resolve_or_create_category(
        user_id=user.id,
        category_name="%%%",
        cat_type=CategoryType.EXPENSE,
    )
    # Must sanitize '%' away and fall back to default 'Umum' rather than matching 'Makanan Ringan'
    assert resolved.name == "Umum"
    assert resolved.id != existing_cat.id

    # Input containing embedded wildcards: 'M%k_n'
    resolved_embedded = orchestrator._resolve_or_create_category(
        user_id=user.id,
        category_name="M%k_n",
        cat_type=CategoryType.EXPENSE,
    )
    # Must sanitize to 'Mkn' and not match 'Makanan Ringan' via SQL wildcard expansion
    assert resolved_embedded.name == "Mkn"
    assert resolved_embedded.id != existing_cat.id


@pytest.mark.asyncio
async def test_handle_message_async_returns_enriched_dict_with_transaction(db_session, sample_user):
    from rezekify.db.models import Account, AccountType
    acc = Account(
        user_id=sample_user.id,
        name="Kas",
        account_type=AccountType.CASH,
        current_balance=Decimal("100000.00"),
    )
    db_session.add(acc)
    db_session.commit()
    _seed_categories(db_session, sample_user.id, ("Makanan", CategoryType.EXPENSE))

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities_async = AsyncMock(
        return_value={
            "action": "expense",
            "amount": 25000,
            "account_name": "Kas",
            "category_name": "Makanan",
            "note": "Nasi Goreng",
        }
    )

    result = await orchestrator.handle_message_async(
        user_id=sample_user.id,
        text="beli nasi goreng 25rb kas",
    )
    assert isinstance(result, dict)
    assert "reply" in result
    assert "Rp 25,000" in result["reply"]
    assert result["transaction_id"] is None
    assert result["transaction"] is None
    assert result["draft"]["amount"] == Decimal("25000")
    assert result["draft"]["account_name"] == "Kas"
    assert result["draft"]["status"] == "PENDING"
    assert result["telemetry"]["operational_free_cash"] is not None


@pytest.mark.asyncio
async def test_handle_message_async_returns_enriched_dict_with_income(db_session, sample_user):
    from rezekify.db.models import Account, AccountType
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("200000.00"),
    )
    db_session.add(acc)
    db_session.commit()
    _seed_categories(db_session, sample_user.id, ("Gaji", CategoryType.INCOME))

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities_async = AsyncMock(
        return_value={
            "action": "income",
            "amount": 100000,
            "account_name": "BCA",
            "category_name": "Gaji",
            "note": "Bonus",
        }
    )

    result = await orchestrator.handle_message_async(
        user_id=sample_user.id,
        text="bonus 100rb bca",
    )
    assert isinstance(result, dict)
    assert "Draf transaksi" in result["reply"]
    assert result["transaction_id"] is None
    assert result["draft"]["amount"] == Decimal("100000")
    assert result["draft"]["type"] == "INCOME"
    assert result["telemetry"]["operational_free_cash"] is not None


@pytest.mark.asyncio
async def test_handle_message_async_returns_enriched_dict_with_transfer(db_session, sample_user):
    from rezekify.db.models import Account, AccountType
    acc1 = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    acc2 = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("50000.00"),
    )
    db_session.add_all([acc1, acc2])
    db_session.commit()

    orchestrator = AgentOrchestrator(db=db_session)
    orchestrator.extract_entities_async = AsyncMock(
        return_value={
            "action": "transfer",
            "amount": 100000,
            "from_account": "BCA",
            "to_account": "GoPay",
            "note": "Top up",
        }
    )

    result = await orchestrator.handle_message_async(
        user_id=sample_user.id,
        text="transfer 100rb dari bca ke gopay",
    )
    assert isinstance(result, dict)
    assert "Draf transaksi" in result["reply"]
    assert result["transaction_id"] is None
    assert result["draft"]["amount"] == Decimal("100000")
    assert result["draft"]["type"] == "TRANSFER"
    assert result["telemetry"]["operational_free_cash"] is not None


@pytest.mark.asyncio
async def test_handle_voice_async_returns_enriched_dict(db_session, sample_user):
    from rezekify.db.models import Account, AccountType
    acc = Account(
        user_id=sample_user.id,
        name="Kas",
        account_type=AccountType.CASH,
        current_balance=Decimal("50000.00"),
    )
    db_session.add(acc)
    db_session.commit()
    _seed_categories(db_session, sample_user.id, ("Minuman", CategoryType.EXPENSE))

    mock_agent = MagicMock()
    mock_agent.aprocess_audio = AsyncMock(
        return_value={
            "transcription": "beli es teh 5rb",
            "action": "expense",
            "amount": 5000,
            "account_name": "Kas",
            "category_name": "Minuman",
            "note": "Es teh",
        }
    )

    orchestrator = AgentOrchestrator(db=db_session, agent=mock_agent)
    result = await orchestrator.handle_voice_async(
        user_id=sample_user.id,
        audio_bytes=b"sample_bytes",
    )
    assert result["success"] is True
    assert result["transcription"] == "beli es teh 5rb"
    assert "Rp 5,000" in result["reply"]
    assert result["transaction_id"] is None
    assert result["draft"]["status"] == "PENDING"
    assert result["telemetry"] is not None


def test_orchestrator_uses_active_key_without_auto_rotation(db_session, sample_user):
    from rezekify.agent.providers.base import CapabilityUnsupported, RateLimitError

    profiles_payload = [
        {
            "id": "prof-openai",
            "name": "OpenAI Multi",
            "protocol": "OPENAI",
            "base_url": "https://api.openai.com/v1",
            "models": ["gpt-4o-mini"],
            "active_key_id": "key-2",
            "keys": [
                {
                    "id": "key-1",
                    "label": "Key 1",
                    "encrypted_key": encrypt_key("sk-key-one"),
                    "key_hint": "...-one",
                },
                {
                    "id": "key-2",
                    "label": "Key 2",
                    "encrypted_key": encrypt_key("sk-key-two"),
                    "key_hint": "...-two",
                },
            ],
        }
    ]
    settings_rec = UserSettings(
        user_id=sample_user.id,
        ai_provider=AIProvider.CUSTOM,
        ai_protocol=AIProtocol.OPENAI,
        ai_base_url="https://api.openai.com/v1",
        ai_model="gpt-4o-mini",
        encrypted_api_key=encrypt_key("sk-legacy-wrong-key"),
        key_hint="...-key",
        is_custom_ai_enabled=True,
        active_profile_id="prof-openai",
        byok_profiles_json=json.dumps(profiles_payload),
    )
    db_session.add(settings_rec)
    db_session.commit()

    mock_system_agent = MagicMock()
    orchestrator = AgentOrchestrator(db=db_session, agent=mock_system_agent)

    resolved, is_custom = orchestrator._resolve_agent_for_user(sample_user.id)
    assert is_custom is True
    assert resolved is not None
    assert resolved.byok.api_key == "sk-key-two"

    used_keys = []

    def _rate_limited(self, *args, **kwargs):
        used_keys.append(self.config.api_key)
        raise RateLimitError("429")

    with patch(
        "rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.process_input",
        _rate_limited,
    ):
        res = orchestrator.run_autonomous_loop(sample_user.id, "beli kopi 20rb")
    assert used_keys == ["sk-key-two"]
    assert "Rate Limit" in res["reply"]
    mock_system_agent.process_input.assert_not_called()

    def _unsupported(self, *args, **kwargs):
        used_keys.append(self.config.api_key)
        raise CapabilityUnsupported("Model tidak mendukung input gambar.")

    with patch(
        "rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.process_input",
        _unsupported,
    ):
        img_reply = orchestrator.handle_message(sample_user.id, "struk", image_bytes=b"img")
    assert used_keys == ["sk-key-two", "sk-key-two"]
    assert "tidak mendukung input gambar" in img_reply
    mock_system_agent.process_input.assert_not_called()

    # Broken active_key_id must return explicit BYOK error, never fall back to self.agent or legacy key
    settings_rec.byok_profiles_json = json.dumps(
        [{**profiles_payload[0], "active_key_id": "deleted-key"}]
    )
    db_session.commit()
    with patch(
        "rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.process_input",
        side_effect=AssertionError("Must not call adapter with broken active_key_id"),
    ):
        broken_res = orchestrator.run_autonomous_loop(sample_user.id, "beli kopi 20rb")
    assert "kustom" in broken_res["reply"].lower()
    mock_system_agent.process_input.assert_not_called()


def test_handle_message_with_meta_propagates_record_transaction_and_pay_bill(db_session, sample_user):
    from datetime import date
    from rezekify.db.models import Category, CategoryType, Vault, VaultType

    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("2000000.00"),
    )
    cat = Category(
        user_id=sample_user.id,
        name="Makanan",
        category_type=CategoryType.EXPENSE,
    )
    bill_vault = Vault(
        user_id=sample_user.id,
        name="Listrik PLN",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("400000.00"),
        allocated_amount=Decimal("400000.00"),
        target_date=date(2026, 1, 31),
        is_locked=True,
    )
    db_session.add_all([acc, cat, bill_vault])
    db_session.commit()

    mock_agent = MagicMock()
    orchestrator = AgentOrchestrator(db=db_session, agent=mock_agent)

    # Case A: autonomous record_transaction
    mock_agent.process_input.side_effect = [
        {
            "raw": json.dumps(
                {
                    "thought": "Mencatat makan siang via BCA.",
                    "tool_call": {
                        "name": "record_transaction",
                        "arguments": {
                            "action": "expense",
                            "amount": 50000,
                            "account_name": "BCA",
                            "category_name": "Makanan",
                            "description": "Nasi Padang",
                        },
                    },
                }
            )
        },
        {
            "raw": json.dumps(
                {
                    "thought": "Transaksi selesai.",
                    "final_response": "**Tercatat** pengeluaran Rp 50.000 via BCA.",
                }
            )
        },
    ]
    meta_a = orchestrator.handle_message_with_meta(
        user_id=sample_user.id, text="makan nasi padang 50rb bca"
    )
    assert meta_a["is_autonomous"] is True
    assert meta_a["reply"] == "**Tercatat** pengeluaran Rp 50.000 via BCA."
    assert meta_a["transaction_id"] is None
    assert meta_a["transaction"] is None
    assert meta_a["telemetry"] is not None
    draft_a = meta_a["draft"]
    assert isinstance(draft_a, dict)
    assert Decimal(str(draft_a["amount"])) == Decimal("50000")
    assert draft_a["account_name"] == "BCA"
    assert draft_a["category_name"] == "Makanan"
    assert draft_a["description"] == "Nasi Padang"
    assert draft_a["type"] == "EXPENSE"
    assert draft_a["status"] == "PENDING"

    mock_agent.process_input.side_effect = [
        {"raw": json.dumps({"thought": "Sapaan.", "final_response": "Halo!"})}
    ]
    str_reply = orchestrator.handle_message(user_id=sample_user.id, text="halo")
    assert str_reply == "Halo!"

    # Case B: autonomous manage_vault(action="pay_bill")
    mock_agent.process_input.side_effect = [
        {
            "raw": json.dumps(
                {
                    "thought": "Membayar tagihan Listrik PLN.",
                    "tool_call": {
                        "name": "manage_vault",
                        "arguments": {
                            "action": "pay_bill",
                            "vault_name": "Listrik PLN",
                            "account_name": "BCA",
                        },
                    },
                }
            )
        },
        {
            "raw": json.dumps(
                {
                    "thought": "Pembayaran selesai.",
                    "final_response": "Tagihan Listrik PLN sebesar Rp 400.000 berhasil dibayar.",
                }
            )
        },
    ]
    meta_b = orchestrator.handle_message_with_meta(
        user_id=sample_user.id, text="bayar tagihan listrik pln pake bca"
    )
    assert meta_b["is_autonomous"] is True
    assert meta_b["transaction_id"] is not None
    assert meta_b["telemetry"] is not None
    tx_b = meta_b["transaction"]
    assert isinstance(tx_b, dict)
    assert str(meta_b["transaction_id"]) == str(tx_b["id"])
    assert Decimal(str(tx_b["amount"])) == Decimal("400000.00")
    assert tx_b["account_name"] == "BCA"
    assert tx_b["category_name"] == "Tagihan"
    assert "Listrik PLN" in tx_b["description"]
    assert tx_b["type"] == "EXPENSE"
    assert Decimal(str(tx_b["account_balance_after"])) == Decimal("1600000.00")


def test_handle_message_with_meta_fast_paths_and_clean_replies(db_session, sample_user):
    acc_bca = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    acc_gopay = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("20000.00"),
    )
    db_session.add_all([acc_bca, acc_gopay])
    db_session.commit()
    _seed_categories(
        db_session,
        sample_user.id,
        ("Makanan", CategoryType.EXPENSE),
        ("Bonus", CategoryType.INCOME),
    )

    # Fast path 2: query_runway
    orchestrator = AgentOrchestrator(db=db_session)
    meta_runway = orchestrator.handle_message_with_meta(user_id=sample_user.id, text="cek runway")
    assert meta_runway["is_autonomous"] is False
    assert meta_runway["transaction"] is None
    assert meta_runway["telemetry"] is not None
    assert "**" not in meta_runway["reply"]
    assert "Status Keuangan Rezekify:" in meta_runway["reply"]

    # Fast path 1: image_bytes receipt OCR
    mock_agent = MagicMock()
    mock_agent.process_input.return_value = {
        "action": "expense",
        "amount": 25000,
        "account_name": "BCA",
        "category_name": "Makanan",
        "note": "Kopi",
    }
    orch_img = AgentOrchestrator(db=db_session, agent=mock_agent)
    meta_img = orch_img.handle_message_with_meta(
        user_id=sample_user.id, text="struk", image_bytes=b"img-bytes"
    )
    assert meta_img["is_autonomous"] is False
    assert meta_img["transaction_id"] is None
    assert meta_img["draft"]["status"] == "PENDING"
    assert "**" not in meta_img["reply"]
    assert "Draf transaksi" in meta_img["reply"]

    # Mocked extract_entities compatibility path (income + transfer)
    orchestrator.extract_entities = MagicMock(
        return_value={"action": "income", "amount": 100000, "account_name": "BCA", "category_name": "Bonus", "note": "Bonus"}
    )
    meta_inc = orchestrator.handle_message_with_meta(user_id=sample_user.id, text="bonus 100rb")
    assert meta_inc["is_autonomous"] is False
    assert meta_inc["draft"]["type"] == "INCOME"
    assert "**" not in meta_inc["reply"]

    orchestrator.extract_entities = MagicMock(
        return_value={
            "action": "transfer",
            "amount": 50000,
            "from_account": "BCA",
            "to_account": "GoPay",
        }
    )
    meta_trf = orchestrator.handle_message_with_meta(
        user_id=sample_user.id, text="transfer 50rb bca ke gopay"
    )
    assert meta_trf["is_autonomous"] is False
    assert meta_trf["draft"]["type"] == "TRANSFER"
    assert "**" not in meta_trf["reply"]


@pytest.mark.asyncio
async def test_arun_autonomous_loop_propagates_pay_bill_transaction(db_session, sample_user):
    from datetime import date
    from rezekify.db.models import Vault, VaultType

    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    bill_vault = Vault(
        user_id=sample_user.id,
        name="Internet",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("300000.00"),
        allocated_amount=Decimal("300000.00"),
        target_date=date(2026, 2, 15),
        is_locked=True,
    )
    db_session.add_all([acc, bill_vault])
    db_session.commit()

    mock_agent = MagicMock()
    mock_agent.aprocess_input = AsyncMock(
        side_effect=[
            {
                "raw": json.dumps(
                    {
                        "thought": "Bayar tagihan internet.",
                        "tool_call": {
                            "name": "manage_vault",
                            "arguments": {
                                "action": "pay_bill",
                                "vault_name": "Internet",
                                "account_name": "BCA",
                            },
                        },
                    }
                )
            },
            {
                "raw": json.dumps(
                    {
                        "thought": "Selesai.",
                        "final_response": "Tagihan Internet lunas.",
                    }
                )
            },
        ]
    )
    orchestrator = AgentOrchestrator(db=db_session, agent=mock_agent)
    res = await orchestrator.arun_autonomous_loop(
        user_id=sample_user.id, prompt="bayar tagihan internet"
    )
    assert res["transaction_id"] is not None
    assert isinstance(res["transaction"], dict)
    assert Decimal(str(res["transaction"]["amount"])) == Decimal("300000.00")
    assert Decimal(str(res["transaction"]["account_balance_after"])) == Decimal("700000.00")








def test_handle_voice_byok_openrouter_multimodal_creates_draft(db_session, sample_user):
    """Voice via BYOK OpenRouter: audio goes to chat/completions input_audio and
    the extraction becomes a pending draft, not a committed transaction."""
    import httpx

    from rezekify.agent.providers.base import BYOKConfig
    from rezekify.agent.runtime import ReActAgent

    acc = Account(
        user_id=sample_user.id,
        name="Tunai",
        account_type=AccountType.CASH,
        current_balance=Decimal("100000.00"),
    )
    db_session.add(acc)
    db_session.commit()
    _seed_categories(db_session, sample_user.id, ("Makanan", CategoryType.EXPENSE))

    agent = ReActAgent(
        byok=BYOKConfig(
            protocol="OPENAI",
            base_url="https://openrouter.ai/api/v1",
            model="meta/muse-ember-1.1:free",
            api_key="sk-test",
        ),
        is_byok=True,
    )
    orchestrator = AgentOrchestrator(db=db_session, agent=agent)
    calls = []

    def _fake_post(self, url, **kwargs):
        calls.append(url)
        body = {
            "choices": [
                {
                    "message": {
                        "content": (
                            '{"transcription":"beli kopi 18 ribu pakai tunai","action":"expense",'
                            '"amount":18000,"account_name":"Tunai","category_name":"Makanan",'
                            '"note":"Kopi"}'
                        )
                    }
                }
            ]
        }
        return httpx.Response(
            status_code=200, json=body, request=httpx.Request("POST", url)
        )

    with patch("httpx.Client.post", new=_fake_post):
        result = orchestrator.handle_voice(
            user_id=sample_user.id, audio_bytes=b"voice", mime_type="audio/wav"
        )

    assert calls == ["https://openrouter.ai/api/v1/chat/completions"]
    assert result["success"] is True
    assert result["transcription"] == "beli kopi 18 ribu pakai tunai"
    assert result["draft"]["status"] == "PENDING"
    assert result["transaction"] is None
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("100000.00")
