"""Confirmation draft trust-boundary tests.

Proves the LLM proposal path cannot invent numbers into the ledger:
draft creation changes no balance, confirmation writes exactly one
transaction, cancellation writes nothing, double-confirm is idempotent,
and the semantic gate rejects missing/unknown/ambiguous arguments.
"""

from decimal import Decimal

import pytest

from rezekify.agent.tools import AgentToolDispatcher
from rezekify.db.models import (
    Account,
    AccountType,
    Category,
    CategoryType,
    DraftStatus,
    LedgerEntry,
    Transaction,
    TransactionDraft,
)
from rezekify.services.runway import RunwayService
from rezekify.services.transaction_drafts import (
    DraftValidationError,
    cancel_draft,
    confirm_draft,
    create_draft,
)


@pytest.fixture
def funded_user(db_session, sample_user):
    account = Account(
        user_id=sample_user.id,
        name="Tunai",
        account_type=AccountType.CASH,
        current_balance=Decimal("1000000.00"),
        is_active=True,
    )
    category = Category(
        user_id=sample_user.id, name="Makanan & Minuman", category_type=CategoryType.EXPENSE
    )
    income_category = Category(
        user_id=sample_user.id, name="Gaji", category_type=CategoryType.INCOME
    )
    db_session.add_all([account, category, income_category])
    db_session.commit()
    db_session.refresh(account)
    return sample_user, account


def _balance(db_session, account_id):
    db_session.expire_all()
    return db_session.query(Account).filter(Account.id == account_id).one().current_balance


def _tx_count(db_session, user_id):
    return db_session.query(Transaction).filter(Transaction.user_id == user_id).count()


def test_draft_creation_does_not_change_balance_or_ledger(db_session, funded_user):
    user, account = funded_user
    draft = create_draft(
        db_session,
        user_id=user.id,
        action="expense",
        amount=Decimal("18000"),
        account_name="Tunai",
        category_name="Makanan & Minuman",
        description="kopi susu",
    )
    assert draft.status == DraftStatus.PENDING
    assert _balance(db_session, account.id) == Decimal("1000000.00")
    assert _tx_count(db_session, user.id) == 0
    assert db_session.query(LedgerEntry).count() == 0


def test_draft_excluded_from_runway(db_session, funded_user):
    user, account = funded_user
    before = RunwayService(db_session).calculate_runway(user.id, use_cache=False)
    create_draft(
        db_session,
        user_id=user.id,
        action="expense",
        amount=Decimal("500000"),
        account_name="Tunai",
        category_name="Makanan & Minuman",
        description="belanja besar",
    )
    after = RunwayService(db_session).calculate_runway(user.id, use_cache=False)
    assert after.operational_free_cash == before.operational_free_cash
    assert after.today_spent == before.today_spent


def test_confirm_writes_exactly_one_transaction(db_session, funded_user):
    user, account = funded_user
    draft = create_draft(
        db_session,
        user_id=user.id,
        action="expense",
        amount=Decimal("18000"),
        account_name="Tunai",
        category_name="Makanan & Minuman",
        description="kopi susu",
    )
    confirmed, tx, balance_after = confirm_draft(db_session, user.id, draft.id)
    assert confirmed.status == DraftStatus.CONFIRMED
    assert confirmed.transaction_id == tx.id
    assert balance_after == Decimal("982000.00")
    assert _tx_count(db_session, user.id) == 1
    entries = db_session.query(LedgerEntry).filter(LedgerEntry.transaction_id == tx.id).all()
    assert len(entries) == 2
    assert sum(e.amount for e in entries if e.entry_type.value == "DEBIT") == Decimal("18000")
    assert sum(e.amount for e in entries if e.entry_type.value == "CREDIT") == Decimal("18000")


def test_double_confirm_is_idempotent(db_session, funded_user):
    user, account = funded_user
    draft = create_draft(
        db_session,
        user_id=user.id,
        action="expense",
        amount=Decimal("18000"),
        account_name="Tunai",
        category_name="Makanan & Minuman",
        description="kopi susu",
    )
    _, tx_first, _ = confirm_draft(db_session, user.id, draft.id)
    _, tx_second, balance_after = confirm_draft(db_session, user.id, draft.id)
    assert tx_second.id == tx_first.id
    assert _tx_count(db_session, user.id) == 1
    assert balance_after == Decimal("982000.00")


def test_cancel_writes_nothing_and_blocks_confirm(db_session, funded_user):
    user, account = funded_user
    draft = create_draft(
        db_session,
        user_id=user.id,
        action="expense",
        amount=Decimal("18000"),
        account_name="Tunai",
        category_name="Makanan & Minuman",
        description="kopi susu",
    )
    cancelled = cancel_draft(db_session, user.id, draft.id)
    assert cancelled.status == DraftStatus.CANCELLED
    # idempotent cancel
    assert cancel_draft(db_session, user.id, draft.id).status == DraftStatus.CANCELLED
    assert _balance(db_session, account.id) == Decimal("1000000.00")
    assert _tx_count(db_session, user.id) == 0
    with pytest.raises(DraftValidationError):
        confirm_draft(db_session, user.id, draft.id)
    assert _tx_count(db_session, user.id) == 0


@pytest.mark.parametrize(
    "kwargs,reason_part",
    [
        ({"account_name": None}, "wajib disebutkan"),
        ({"account_name": "Bank Gaib"}, "tidak ditemukan"),
        ({"category_name": None}, "Kategori wajib"),
        ({"category_name": "Kategori Gaib"}, "tidak ditemukan"),
        ({"amount": Decimal("0")}, "lebih besar dari 0"),
        ({"amount": Decimal("-5000")}, "lebih besar dari 0"),
    ],
)
def test_semantic_gate_rejects_invented_arguments(db_session, funded_user, kwargs, reason_part):
    user, account = funded_user
    base = {
        "action": "expense",
        "amount": Decimal("18000"),
        "account_name": "Tunai",
        "category_name": "Makanan & Minuman",
        "description": "kopi susu",
    }
    base.update(kwargs)
    with pytest.raises(DraftValidationError) as excinfo:
        create_draft(db_session, user_id=user.id, **base)
    assert reason_part in str(excinfo.value)
    db_session.rollback()
    assert _balance(db_session, account.id) == Decimal("1000000.00")
    assert _tx_count(db_session, user.id) == 0
    assert db_session.query(TransactionDraft).count() == 0
    # unknown category must not be auto-created
    assert (
        db_session.query(Category).filter(Category.name == "Kategori Gaib").count() == 0
    )


def test_ambiguous_account_is_rejected_not_guessed(db_session, funded_user):
    user, account = funded_user
    for name in ("BCA Utama", "BCA Cadangan"):
        db_session.add(
            Account(
                user_id=user.id,
                name=name,
                account_type=AccountType.BANK,
                current_balance=Decimal("500000.00"),
                is_active=True,
            )
        )
    db_session.commit()
    with pytest.raises(DraftValidationError) as excinfo:
        create_draft(
            db_session,
            user_id=user.id,
            action="expense",
            amount=Decimal("18000"),
            account_name="BCA",
            category_name="Makanan & Minuman",
            description="kopi susu",
        )
    assert "ambigu" in str(excinfo.value)
    assert _tx_count(db_session, user.id) == 0


def test_unreasonable_amount_is_flagged_as_warning(db_session, funded_user):
    user, account = funded_user
    draft = create_draft(
        db_session,
        user_id=user.id,
        action="expense",
        amount=Decimal("60000000"),
        account_name="Tunai",
        category_name="Makanan & Minuman",
        description="pembelian sangat besar",
    )
    assert draft.warnings_json is not None
    assert "Nominal besar" in draft.warnings_json
    assert "melebihi saldo" in draft.warnings_json
    assert _balance(db_session, account.id) == Decimal("1000000.00")


def test_record_transaction_tool_creates_draft_not_transaction(db_session, funded_user):
    user, account = funded_user
    dispatcher = AgentToolDispatcher(db_session)
    result = dispatcher.dispatch(
        user_id=user.id,
        tool_name="record_transaction",
        arguments={
            "action": "expense",
            "amount": 18000,
            "account_name": "Tunai",
            "category_name": "Makanan & Minuman",
            "description": "kopi susu",
        },
    )
    assert result["status"] == "draft_created"
    assert result["transaction"] is None
    assert result["draft"]["status"] == "PENDING"
    assert _balance(db_session, account.id) == Decimal("1000000.00")
    assert _tx_count(db_session, user.id) == 0


def test_record_transaction_tool_rejects_unknown_account(db_session, funded_user):
    user, account = funded_user
    dispatcher = AgentToolDispatcher(db_session)
    result = dispatcher.dispatch(
        user_id=user.id,
        tool_name="record_transaction",
        arguments={
            "action": "expense",
            "amount": 18000,
            "account_name": "Bank Gaib",
            "category_name": "Makanan & Minuman",
            "description": "kopi susu",
        },
    )
    assert result["status"] == "error"
    assert "tidak ditemukan" in result["message"]
    assert _tx_count(db_session, user.id) == 0
    assert db_session.query(TransactionDraft).count() == 0


def test_income_and_transfer_drafts_confirm(db_session, funded_user):
    user, account = funded_user
    savings = Account(
        user_id=user.id,
        name="Tabungan",
        account_type=AccountType.BANK,
        current_balance=Decimal("200000.00"),
        is_active=True,
    )
    db_session.add(savings)
    db_session.commit()

    income_draft = create_draft(
        db_session,
        user_id=user.id,
        action="income",
        amount=Decimal("3000000"),
        account_name="Tunai",
        category_name="Gaji",
        description="gaji bulanan",
    )
    assert _balance(db_session, account.id) == Decimal("1000000.00")
    confirm_draft(db_session, user.id, income_draft.id)
    assert _balance(db_session, account.id) == Decimal("4000000.00")

    transfer_draft = create_draft(
        db_session,
        user_id=user.id,
        action="transfer",
        amount=Decimal("500000"),
        account_name="Tunai",
        to_account_name="Tabungan",
        description="pindah ke tabungan",
    )
    assert _balance(db_session, savings.id) == Decimal("200000.00")
    confirm_draft(db_session, user.id, transfer_draft.id)
    assert _balance(db_session, account.id) == Decimal("3500000.00")
    assert _balance(db_session, savings.id) == Decimal("700000.00")
    assert _tx_count(db_session, user.id) == 2
