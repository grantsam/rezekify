"""D2: Sesuaikan Saldo mencatat transaksi koreksi lewat ledger."""

from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from rezekify.api.deps import get_current_user, get_db
from rezekify.api.main import app
from rezekify.db.models import (
    Account,
    AccountType,
    Category,
    CategoryType,
    EntryType,
    LedgerEntry,
    Transaction,
    User,
)
from rezekify.services.runway import RunwayService


@pytest.fixture
def client(db_session, sample_user):
    prev_db = app.dependency_overrides.get(get_db)
    prev_user = app.dependency_overrides.get(get_current_user)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_current_user] = lambda: sample_user
    try:
        yield TestClient(app, raise_server_exceptions=False)
    finally:
        for dep, prev in ((get_db, prev_db), (get_current_user, prev_user)):
            if prev is None:
                app.dependency_overrides.pop(dep, None)
            else:
                app.dependency_overrides[dep] = prev


def make_account(db_session, user, balance, account_type=AccountType.BANK, is_active=True):
    account = Account(
        user_id=user.id,
        name="Rekening Uji",
        account_type=account_type,
        current_balance=Decimal(balance),
        is_active=is_active,
    )
    db_session.add(account)
    db_session.commit()
    db_session.refresh(account)
    return account


def adjust(client, account, actual_balance, **extra):
    return client.post(
        f"/api/v1/accounts/{account.id}/adjust-balance",
        json={"actual_balance": actual_balance, **extra},
    )


def only_transaction(db_session):
    transactions = db_session.query(Transaction).all()
    assert len(transactions) == 1
    return transactions[0]


def assert_correction(db_session, account, *, amount, category_type, account_entry_type):
    """Transaksi koreksi seimbang: kategori Penyesuaian Saldo + entri rekening."""
    tx = only_transaction(db_session)
    assert tx.source_channel == "WEB_UI"
    assert "Penyesuaian Saldo" in tx.description

    entries = db_session.query(LedgerEntry).filter_by(transaction_id=tx.id).all()
    assert len(entries) == 2
    debit = sum(e.amount for e in entries if e.entry_type == EntryType.DEBIT)
    credit = sum(e.amount for e in entries if e.entry_type == EntryType.CREDIT)
    assert debit == credit == Decimal(amount)

    account_entry = next(e for e in entries if e.account_id == account.id)
    assert account_entry.entry_type == account_entry_type

    category_entry = next(e for e in entries if e.category_id is not None)
    category = db_session.get(Category, category_entry.category_id)
    assert category.name == "Penyesuaian Saldo"
    assert category.category_type == category_type
    assert category.user_id == account.user_id


def test_positive_difference_records_income_adjustment(
    client, db_session, sample_user, monkeypatch
):
    account = make_account(db_session, sample_user, "3100000.00")
    cleared = []
    monkeypatch.setattr(
        RunwayService,
        "clear_cache",
        classmethod(lambda cls, user_id=None: cleared.append(user_id)),
    )

    response = adjust(client, account, "3200000.00", notes="cek mutasi")

    assert response.status_code == 200, response.text
    assert cleared and all(user_id == sample_user.id for user_id in cleared)
    assert only_transaction(db_session).description == "Penyesuaian Saldo: cek mutasi"
    assert Decimal(str(response.json()["current_balance"])) == Decimal("3200000.00")
    db_session.refresh(account)
    assert account.current_balance == Decimal("3200000.00")
    assert_correction(
        db_session,
        account,
        amount="100000.00",
        category_type=CategoryType.INCOME,
        account_entry_type=EntryType.DEBIT,
    )


def test_negative_difference_records_expense_adjustment(client, db_session, sample_user):
    account = make_account(db_session, sample_user, "3200000.00")

    response = adjust(client, account, "3000000.00")

    assert response.status_code == 200, response.text
    db_session.refresh(account)
    assert account.current_balance == Decimal("3000000.00")
    assert_correction(
        db_session,
        account,
        amount="200000.00",
        category_type=CategoryType.EXPENSE,
        account_entry_type=EntryType.CREDIT,
    )


def test_zero_difference_returns_400_without_transaction(client, db_session, sample_user):
    account = make_account(db_session, sample_user, "3200000.00")

    response = adjust(client, account, "3200000.00")

    assert response.status_code == 400
    assert response.json()["detail"] == "Saldo sudah sesuai, tidak ada penyesuaian."
    assert db_session.query(Transaction).count() == 0


@pytest.mark.parametrize(
    "actual_balance,amount,category_type,account_entry_type",
    [
        # Utang sebenarnya lebih besar: expense menaikkan saldo LIABILITY.
        ("1200000.00", "200000.00", CategoryType.EXPENSE, EntryType.CREDIT),
        # Utang sebenarnya lebih kecil: income menurunkan saldo LIABILITY.
        ("800000.00", "200000.00", CategoryType.INCOME, EntryType.DEBIT),
    ],
)
def test_liability_adjustment_uses_reversed_direction(
    client, db_session, sample_user, actual_balance, amount, category_type, account_entry_type
):
    account = make_account(
        db_session, sample_user, "1000000.00", account_type=AccountType.LIABILITY
    )

    response = adjust(client, account, actual_balance)

    assert response.status_code == 200, response.text
    db_session.refresh(account)
    assert account.current_balance == Decimal(actual_balance)
    assert_correction(
        db_session,
        account,
        amount=amount,
        category_type=category_type,
        account_entry_type=account_entry_type,
    )


def test_other_users_account_returns_404(client, db_session, sample_user):
    other = User(
        email="other_adjust@rezekify.local",
        password_hash="test_hash",
        full_name="User Lain",
        monthly_cycle_day=25,
    )
    db_session.add(other)
    db_session.commit()
    account = make_account(db_session, other, "1000000.00")

    response = adjust(client, account, "1100000.00")

    assert response.status_code == 404
    db_session.refresh(account)
    assert account.current_balance == Decimal("1000000.00")
    assert db_session.query(Transaction).count() == 0


def test_inactive_account_returns_400(client, db_session, sample_user):
    account = make_account(db_session, sample_user, "1000000.00", is_active=False)

    response = adjust(client, account, "1100000.00")

    assert response.status_code == 400
    db_session.refresh(account)
    assert account.current_balance == Decimal("1000000.00")
    assert db_session.query(Transaction).count() == 0


def test_adjustment_category_auto_created_per_type_and_reused(
    client, db_session, sample_user
):
    account = make_account(db_session, sample_user, "1000000.00")
    assert db_session.query(Category).count() == 0

    assert adjust(client, account, "1100000.00").status_code == 200
    assert adjust(client, account, "1200000.00").status_code == 200
    assert adjust(client, account, "900000.00").status_code == 200

    categories = (
        db_session.query(Category)
        .filter_by(user_id=sample_user.id, name="Penyesuaian Saldo")
        .all()
    )
    assert sorted(c.category_type.value for c in categories) == ["EXPENSE", "INCOME"]
    db_session.refresh(account)
    assert account.current_balance == Decimal("900000.00")


@pytest.mark.parametrize("actual_balance", ["1000000.001", "999999.999", "-0.001"])
def test_sub_cent_actual_balance_rejected(client, db_session, sample_user, actual_balance):
    account = make_account(db_session, sample_user, "1000000.00")

    response = adjust(client, account, actual_balance)

    assert response.status_code in (400, 422), response.text
    assert "2 angka desimal" in response.text
    db_session.refresh(account)
    assert account.current_balance == Decimal("1000000.00")
    assert db_session.query(Transaction).count() == 0


def test_negative_actual_balance_accepted(client, db_session, sample_user):
    account = make_account(db_session, sample_user, "1000000.00")

    response = adjust(client, account, "-50000.00")

    assert response.status_code == 200, response.text
    db_session.refresh(account)
    assert account.current_balance == Decimal("-50000.00")
    assert_correction(
        db_session,
        account,
        amount="1050000.00",
        category_type=CategoryType.EXPENSE,
        account_entry_type=EntryType.CREDIT,
    )


@pytest.mark.parametrize(
    "actual_balance", ["10000000000000", "10000000000000.00", "-10000000000000", "99999999999999"]
)
def test_giant_actual_balance_rejected(client, db_session, sample_user, actual_balance):
    account = make_account(db_session, sample_user, "1000000.00")

    response = adjust(client, account, actual_balance)

    assert response.status_code in (400, 422), response.text
    assert "terlalu besar" in response.text
    db_session.refresh(account)
    assert account.current_balance == Decimal("1000000.00")
    assert db_session.query(Transaction).count() == 0
