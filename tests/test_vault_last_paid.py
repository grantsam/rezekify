"""D5: status lunas tagihan diturunkan dari transaksi pembayaran terakhir."""

from datetime import date, datetime, timezone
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
    Vault,
    VaultType,
)
from rezekify.services.ledger import LedgerService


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


def make_account(db_session, user, balance="5000000.00"):
    account = Account(
        user_id=user.id,
        name="Rekening Uji",
        account_type=AccountType.BANK,
        current_balance=Decimal(balance),
        is_active=True,
    )
    db_session.add(account)
    db_session.commit()
    db_session.refresh(account)
    return account


def make_vault(db_session, user, name="Listrik PLN", vault_type=VaultType.FIXED_BILL):
    vault = Vault(
        user_id=user.id,
        name=name,
        vault_type=vault_type,
        target_amount=Decimal("500000.00"),
        allocated_amount=Decimal("500000.00"),
        target_date=date(2026, 12, 25),
        is_locked=True,
    )
    db_session.add(vault)
    db_session.commit()
    db_session.refresh(vault)
    return vault


def make_category(db_session, user):
    category = Category(
        user_id=user.id, name="Tagihan", category_type=CategoryType.EXPENSE
    )
    db_session.add(category)
    db_session.commit()
    db_session.refresh(category)
    return category


def record_payment(db_session, user, account, category, vault, amount, when):
    return LedgerService(db_session).record_expense(
        user_id=user.id,
        account_id=account.id,
        category_id=category.id,
        amount=Decimal(amount),
        description=f"Pembayaran tagihan: {vault.name}",
        source_channel="WEB_UI",
        transaction_date=when,
        vault_id=vault.id,
    )


def list_vault(client, vault_id):
    response = client.get("/api/v1/vaults/")
    assert response.status_code == 200, response.text
    return next(v for v in response.json() if v["id"] == str(vault_id))


def test_pay_bill_then_list_and_detail_show_last_paid(client, db_session, sample_user):
    account = make_account(db_session, sample_user)
    vault = make_vault(db_session, sample_user)

    pay = client.post(
        f"/api/v1/vaults/{vault.id}/pay-bill",
        json={"account_id": str(account.id), "amount": "475000.00"},
    )
    assert pay.status_code == 200, pay.text
    paid_vault = pay.json()["vault"]
    assert Decimal(str(paid_vault["last_paid_amount"])) == Decimal("475000.00")
    assert paid_vault["last_paid_at"] is not None

    listed = list_vault(client, vault.id)
    assert Decimal(str(listed["last_paid_amount"])) == Decimal("475000.00")
    assert listed["last_paid_at"] == paid_vault["last_paid_at"]

    detail = client.get(f"/api/v1/vaults/{vault.id}")
    assert detail.status_code == 200, detail.text
    assert Decimal(str(detail.json()["last_paid_amount"])) == Decimal("475000.00")
    assert detail.json()["last_paid_at"] == paid_vault["last_paid_at"]


def test_vault_without_payment_has_null_last_paid(client, db_session, sample_user):
    bill = make_vault(db_session, sample_user)
    savings = make_vault(
        db_session, sample_user, name="Dana Darurat", vault_type=VaultType.SAVINGS
    )

    for vault in (bill, savings):
        listed = list_vault(client, vault.id)
        assert listed["last_paid_at"] is None
        assert listed["last_paid_amount"] is None
        detail = client.get(f"/api/v1/vaults/{vault.id}")
        assert detail.json()["last_paid_at"] is None
        assert detail.json()["last_paid_amount"] is None


def test_latest_payment_wins(client, db_session, sample_user):
    account = make_account(db_session, sample_user)
    category = make_category(db_session, sample_user)
    vault = make_vault(db_session, sample_user)
    record_payment(
        db_session, sample_user, account, category, vault, "400000.00",
        datetime(2026, 10, 25, 9, 0, tzinfo=timezone.utc),
    )
    record_payment(
        db_session, sample_user, account, category, vault, "550000.00",
        datetime(2026, 11, 25, 9, 0, tzinfo=timezone.utc),
    )

    listed = list_vault(client, vault.id)
    assert Decimal(str(listed["last_paid_amount"])) == Decimal("550000.00")
    assert listed["last_paid_at"].startswith("2026-11-25T09:00:00")


def test_deleted_payment_not_counted_falls_back_to_previous(
    client, db_session, sample_user
):
    account = make_account(db_session, sample_user)
    category = make_category(db_session, sample_user)
    vault = make_vault(db_session, sample_user)
    record_payment(
        db_session, sample_user, account, category, vault, "400000.00",
        datetime(2026, 10, 25, 9, 0, tzinfo=timezone.utc),
    )
    latest = record_payment(
        db_session, sample_user, account, category, vault, "550000.00",
        datetime(2026, 11, 25, 9, 0, tzinfo=timezone.utc),
    )

    deleted = client.delete(f"/api/v1/transactions/{latest.id}")
    assert deleted.status_code == 200, deleted.text

    listed = list_vault(client, vault.id)
    assert Decimal(str(listed["last_paid_amount"])) == Decimal("400000.00")
    assert listed["last_paid_at"].startswith("2026-10-25T09:00:00")


def test_other_tenant_payment_entry_not_counted(client, db_session, sample_user):
    vault = make_vault(db_session, sample_user)
    other = User(
        email="other_last_paid@rezekify.local",
        password_hash="test_hash",
        full_name="User Lain",
        monthly_cycle_day=25,
    )
    db_session.add(other)
    db_session.commit()
    db_session.refresh(other)
    tx = Transaction(
        user_id=other.id,
        description="Pembayaran tenant lain",
        source_channel="WEB_UI",
        transaction_date=datetime(2026, 11, 25, 9, 0, tzinfo=timezone.utc),
    )
    db_session.add(tx)
    db_session.flush()
    db_session.add(
        LedgerEntry(
            transaction_id=tx.id,
            user_id=other.id,
            vault_id=vault.id,
            entry_type=EntryType.DEBIT,
            amount=Decimal("999000.00"),
        )
    )
    db_session.commit()

    listed = list_vault(client, vault.id)
    assert listed["last_paid_at"] is None
    assert listed["last_paid_amount"] is None
