"""Tests for LedgerService deterministic double-entry accounting."""

from decimal import Decimal
from unittest.mock import patch
from uuid import UUID
import pytest
from sqlalchemy import event
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Query, Session

from rezekify.db.models import Account, AccountType, Category, CategoryType, EntryType, LedgerEntry, Transaction, User, Vault, VaultType
from rezekify.services.ledger import LedgerService


def test_record_expense_balanced_ledger(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("100000.00"),
    )
    cat = Category(
        user_id=sample_user.id,
        name="Makanan",
        category_type=CategoryType.EXPENSE,
    )
    db_session.add_all([acc, cat])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=cat.id,
        amount=Decimal("25000.00"),
        description="Nasi Padang",
        source_channel="TELEGRAM",
    )

    db_session.refresh(acc)
    assert acc.current_balance == Decimal("75000.00")
    assert len(tx.ledger_entries) == 2
    debits = sum(e.amount for e in tx.ledger_entries if e.entry_type == EntryType.DEBIT)
    credits = sum(e.amount for e in tx.ledger_entries if e.entry_type == EntryType.CREDIT)
    assert debits == credits == Decimal("25000.00")


def test_record_income_balanced_ledger(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    cat = Category(
        user_id=sample_user.id,
        name="Gaji",
        category_type=CategoryType.INCOME,
    )
    db_session.add_all([acc, cat])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_income(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=cat.id,
        amount=Decimal("1000000.00"),
        description="Gaji Bulanan",
    )

    db_session.refresh(acc)
    assert acc.current_balance == Decimal("1500000.00")
    debits = sum(e.amount for e in tx.ledger_entries if e.entry_type == EntryType.DEBIT)
    credits = sum(e.amount for e in tx.ledger_entries if e.entry_type == EntryType.CREDIT)
    assert debits == credits == Decimal("1000000.00")


def test_record_transfer_balanced_ledger(db_session, sample_user):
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

    service = LedgerService(db_session)
    tx = service.record_transfer(
        user_id=sample_user.id,
        from_account_id=acc_bca.id,
        to_account_id=acc_gopay.id,
        amount=Decimal("100000.00"),
        description="Top up GoPay dari BCA",
    )

    db_session.refresh(acc_bca)
    db_session.refresh(acc_gopay)
    assert acc_bca.current_balance == Decimal("400000.00")
    assert acc_gopay.current_balance == Decimal("150000.00")
    debits = sum(e.amount for e in tx.ledger_entries if e.entry_type == EntryType.DEBIT)
    credits = sum(e.amount for e in tx.ledger_entries if e.entry_type == EntryType.CREDIT)
    assert debits == credits == Decimal("100000.00")


def test_delete_transaction_reverses_balance(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("150000.00"),
        description="Belanja",
    )
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("350000.00")

    deleted = service.delete_transaction(user_id=sample_user.id, transaction_id=tx.id)
    assert deleted is True
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("500000.00")


def test_negative_or_zero_amount_rejected(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="Cash",
        account_type=AccountType.CASH,
        current_balance=Decimal("10000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    service = LedgerService(db_session)
    with pytest.raises(ValueError, match="Nominal transaksi harus lebih besar dari 0"):
        service.record_expense(
            user_id=sample_user.id,
            account_id=acc.id,
            category_id=None,
            amount=Decimal("0.00"),
            description="Zero amount",
        )

    with pytest.raises(ValueError, match="Nominal transaksi harus lebih besar dari 0"):
        service.record_expense(
            user_id=sample_user.id,
            account_id=acc.id,
            category_id=None,
            amount=Decimal("-5000.00"),
            description="Negative amount",
        )


def test_delete_income_transaction_reverses_balance(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("200000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_income(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("300000.00"),
        description="Freelance",
    )
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("500000.00")

    deleted = service.delete_transaction(user_id=sample_user.id, transaction_id=tx.id)
    assert deleted is True
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("200000.00")


def test_delete_transfer_transaction_reverses_balance(db_session, sample_user):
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
        current_balance=Decimal("100000.00"),
    )
    db_session.add_all([acc1, acc2])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_transfer(
        user_id=sample_user.id,
        from_account_id=acc1.id,
        to_account_id=acc2.id,
        amount=Decimal("150000.00"),
    )
    db_session.refresh(acc1)
    db_session.refresh(acc2)
    assert acc1.current_balance == Decimal("350000.00")
    assert acc2.current_balance == Decimal("250000.00")

    deleted = service.delete_transaction(user_id=sample_user.id, transaction_id=tx.id)
    assert deleted is True
    db_session.refresh(acc1)
    db_session.refresh(acc2)
    assert acc1.current_balance == Decimal("500000.00")
    assert acc2.current_balance == Decimal("100000.00")


def test_transfer_same_account_rejected(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    service = LedgerService(db_session)
    with pytest.raises(ValueError, match="Rekening asal dan rekening tujuan tidak boleh sama"):
        service.record_transfer(
            user_id=sample_user.id,
            from_account_id=acc.id,
            to_account_id=acc.id,
            amount=Decimal("50000.00"),
        )


def test_cross_tenant_isolation_enforced(db_session, sample_user):
    from sqlalchemy.orm.exc import NoResultFound
    from rezekify.db.models import User

    other_user = User(
        email="other_user@rezekify.local",
        password_hash="hash_other",
        full_name="User Lain",
    )
    db_session.add(other_user)
    db_session.commit()

    other_acc = Account(
        user_id=other_user.id,
        name="Other Bank",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    db_session.add(other_acc)
    db_session.commit()

    service = LedgerService(db_session)
    # sample_user cannot spend from other_user's account
    with pytest.raises(NoResultFound):
        service.record_expense(
            user_id=sample_user.id,
            account_id=other_acc.id,
            category_id=None,
            amount=Decimal("50000.00"),
            description="Illegal spend",
        )

    # other_user creates a transaction, sample_user cannot delete it
    other_tx = service.record_expense(
        user_id=other_user.id,
        account_id=other_acc.id,
        category_id=None,
        amount=Decimal("50000.00"),
        description="Valid other spend",
    )
    with pytest.raises(NoResultFound):
        service.delete_transaction(user_id=sample_user.id, transaction_id=other_tx.id)


def test_update_expense_amount_adjusts_balance(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    cat = Category(
        user_id=sample_user.id,
        name="Makanan",
        category_type=CategoryType.EXPENSE,
    )
    db_session.add_all([acc, cat])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=cat.id,
        amount=Decimal("100000.00"),
        description="Makan Siang",
    )
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("900000.00")

    # Increase expense from 100,000 to 150,000
    updated_tx = service.update_transaction(
        user_id=sample_user.id,
        transaction_id=tx.id,
        amount=Decimal("150000.00"),
        description="Makan Siang Mewah",
        account_id=acc.id,
        category_id=cat.id,
    )
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("850000.00")
    assert updated_tx.description == "Makan Siang Mewah"
    assert len(updated_tx.ledger_entries) == 2
    debits = sum(e.amount for e in updated_tx.ledger_entries if e.entry_type == EntryType.DEBIT)
    credits = sum(e.amount for e in updated_tx.ledger_entries if e.entry_type == EntryType.CREDIT)
    assert debits == credits == Decimal("150000.00")

    # Decrease expense from 150,000 to 60,000
    service.update_transaction(
        user_id=sample_user.id,
        transaction_id=tx.id,
        amount=Decimal("60000.00"),
        description="Makan Siang Hemat",
        account_id=acc.id,
        category_id=cat.id,
    )
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("940000.00")


def test_update_expense_switch_account(db_session, sample_user):
    acc_bca = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    acc_gopay = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("500000.00"),
    )
    db_session.add_all([acc_bca, acc_gopay])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_expense(
        user_id=sample_user.id,
        account_id=acc_bca.id,
        category_id=None,
        amount=Decimal("100000.00"),
        description="Beli Kopi",
    )
    db_session.refresh(acc_bca)
    db_session.refresh(acc_gopay)
    assert acc_bca.current_balance == Decimal("900000.00")
    assert acc_gopay.current_balance == Decimal("500000.00")

    # Switch account from BCA to GoPay and change amount to 120,000
    updated_tx = service.update_transaction(
        user_id=sample_user.id,
        transaction_id=tx.id,
        amount=Decimal("120000.00"),
        description="Beli Kopi Specialty",
        account_id=acc_gopay.id,
        category_id=None,
    )
    db_session.refresh(acc_bca)
    db_session.refresh(acc_gopay)
    # BCA is refunded original 100,000
    assert acc_bca.current_balance == Decimal("1000000.00")
    # GoPay is charged new 120,000
    assert acc_gopay.current_balance == Decimal("380000.00")
    credit_entry = next(e for e in updated_tx.ledger_entries if e.entry_type == EntryType.CREDIT)
    assert credit_entry.account_id == acc_gopay.id


def test_update_income_amount_adjusts_balance(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_income(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("1000000.00"),
        description="Freelance",
    )
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("1500000.00")

    # Increase income to 1,200,000
    updated_tx = service.update_transaction(
        user_id=sample_user.id,
        transaction_id=tx.id,
        amount=Decimal("1200000.00"),
        description="Freelance Bonus",
        account_id=acc.id,
    )
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("1700000.00")
    debits = sum(e.amount for e in updated_tx.ledger_entries if e.entry_type == EntryType.DEBIT)
    credits = sum(e.amount for e in updated_tx.ledger_entries if e.entry_type == EntryType.CREDIT)
    assert debits == credits == Decimal("1200000.00")

    # Decrease income to 800,000
    service.update_transaction(
        user_id=sample_user.id,
        transaction_id=tx.id,
        amount=Decimal("800000.00"),
        description="Freelance Partial",
        account_id=acc.id,
    )
    db_session.refresh(acc)
    assert acc.current_balance == Decimal("1300000.00")


def test_update_transfer_amount_and_accounts(db_session, sample_user):
    acc_bca = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    acc_gopay = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("500000.00"),
    )
    acc_mandiri = Account(
        user_id=sample_user.id,
        name="Mandiri",
        account_type=AccountType.BANK,
        current_balance=Decimal("2000000.00"),
    )
    db_session.add_all([acc_bca, acc_gopay, acc_mandiri])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_transfer(
        user_id=sample_user.id,
        from_account_id=acc_bca.id,
        to_account_id=acc_gopay.id,
        amount=Decimal("200000.00"),
        description="Topup",
    )
    db_session.refresh(acc_bca)
    db_session.refresh(acc_gopay)
    db_session.refresh(acc_mandiri)
    assert acc_bca.current_balance == Decimal("800000.00")
    assert acc_gopay.current_balance == Decimal("700000.00")
    assert acc_mandiri.current_balance == Decimal("2000000.00")

    # Update transfer: change source from BCA to Mandiri, change amount from 200,000 to 300,000
    updated_tx = service.update_transaction(
        user_id=sample_user.id,
        transaction_id=tx.id,
        amount=Decimal("300000.00"),
        description="Topup Mandiri ke GoPay",
        account_id=acc_mandiri.id,
        to_account_id=acc_gopay.id,
    )
    db_session.refresh(acc_bca)
    db_session.refresh(acc_gopay)
    db_session.refresh(acc_mandiri)

    # BCA restored: 800,000 + 200,000 = 1,000,000
    assert acc_bca.current_balance == Decimal("1000000.00")
    # GoPay: 700,000 - 200,000 (reversal) + 300,000 (new) = 800,000
    assert acc_gopay.current_balance == Decimal("800000.00")
    # Mandiri: 2,000,000 - 300,000 = 1,700,000
    assert acc_mandiri.current_balance == Decimal("1700000.00")

    credit_entry = next(e for e in updated_tx.ledger_entries if e.entry_type == EntryType.CREDIT)
    debit_entry = next(e for e in updated_tx.ledger_entries if e.entry_type == EntryType.DEBIT)
    assert credit_entry.account_id == acc_mandiri.id
    assert debit_entry.account_id == acc_gopay.id
    assert credit_entry.amount == debit_entry.amount == Decimal("300000.00")


def test_update_transaction_tenant_isolation(db_session, sample_user):
    from sqlalchemy.orm.exc import NoResultFound
    from rezekify.db.models import User

    other_user = User(
        email="other_user_update@rezekify.local",
        password_hash="hash_other",
        full_name="Other User",
    )
    db_session.add(other_user)
    db_session.commit()

    user_a_acc = Account(
        user_id=sample_user.id,
        name="User A Acc",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    user_b_acc = Account(
        user_id=other_user.id,
        name="User B Acc",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    user_b_cat = Category(
        user_id=other_user.id,
        name="User B Category",
        category_type=CategoryType.EXPENSE,
    )
    db_session.add_all([user_a_acc, user_b_acc, user_b_cat])
    db_session.commit()

    service = LedgerService(db_session)
    tx_a = service.record_expense(
        user_id=sample_user.id,
        account_id=user_a_acc.id,
        category_id=None,
        amount=Decimal("50000.00"),
        description="User A Item",
    )

    # 1. User B cannot update User A's transaction
    with pytest.raises(NoResultFound):
        service.update_transaction(
            user_id=other_user.id,
            transaction_id=tx_a.id,
            amount=Decimal("60000.00"),
            description="Unauthorized Update",
            account_id=user_b_acc.id,
        )

    # 2. User A cannot use User B's account
    with pytest.raises(ValueError, match="Rekening tidak ditemukan atau tidak dapat diakses"):
        service.update_transaction(
            user_id=sample_user.id,
            transaction_id=tx_a.id,
            amount=Decimal("60000.00"),
            description="Account Theft",
            account_id=user_b_acc.id,
        )

    # 3. User A cannot use User B's category
    with pytest.raises(ValueError, match="Kategori tidak ditemukan atau tidak dapat diakses"):
        service.update_transaction(
            user_id=sample_user.id,
            transaction_id=tx_a.id,
            amount=Decimal("60000.00"),
            description="Category Theft",
            account_id=user_a_acc.id,
            category_id=user_b_cat.id,
        )


def test_update_transaction_negative_amount_rejected(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="Cash",
        account_type=AccountType.CASH,
        current_balance=Decimal("100000.00"),
    )
    db_session.add(acc)
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("50000.00"),
        description="Belanja",
    )

    with pytest.raises(ValueError, match="Nominal transaksi harus lebih besar dari 0"):
        service.update_transaction(
            user_id=sample_user.id,
            transaction_id=tx.id,
            amount=Decimal("0.00"),
            description="Zero amount",
            account_id=acc.id,
        )


def test_update_expense_with_vault_id(db_session, sample_user):
    from rezekify.db.models import Vault, VaultType

    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    v_bill = Vault(
        user_id=sample_user.id,
        name="PLN Pasca",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("300000.00"),
        allocated_amount=Decimal("300000.00"),
    )
    v_savings = Vault(
        user_id=sample_user.id,
        name="Tabungan",
        vault_type=VaultType.SAVINGS,
        target_amount=Decimal("1000000.00"),
        allocated_amount=Decimal("100000.00"),
    )
    db_session.add_all([acc, v_bill, v_savings])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("200000.00"),
        description="Tagihan Listrik",
    )

    # 1. Reject linking non-FIXED_BILL vault
    with pytest.raises(ValueError, match="Pos dana tagihan tetap"):
        service.update_transaction(
            user_id=sample_user.id,
            transaction_id=tx.id,
            amount=Decimal("200000.00"),
            description="Tagihan Listrik",
            account_id=acc.id,
            vault_id=v_savings.id,
        )

    # 2. Successfully update and link FIXED_BILL vault
    updated = service.update_transaction(
        user_id=sample_user.id,
        transaction_id=tx.id,
        amount=Decimal("200000.00"),
        description="Tagihan Listrik",
        account_id=acc.id,
        vault_id=v_bill.id,
    )
    debit = next(e for e in updated.ledger_entries if e.entry_type == EntryType.DEBIT)
    assert debit.vault_id == v_bill.id

    # 3. Update without specifying vault_id (defaults to None) preserves existing vault_id
    updated_preserve = service.update_transaction(
        user_id=sample_user.id,
        transaction_id=tx.id,
        amount=Decimal("250000.00"),
        description="Tagihan Listrik Update",
        account_id=acc.id,
    )
    debit_preserve = next(e for e in updated_preserve.ledger_entries if e.entry_type == EntryType.DEBIT)
    assert debit_preserve.vault_id == v_bill.id

    with pytest.raises(ValueError, match="Nominal transaksi harus lebih besar dari 0"):
        service.update_transaction(
            user_id=sample_user.id,
            transaction_id=tx.id,
            amount=Decimal("-10000.00"),
            description="Negative amount",
            account_id=acc.id,
        )


def test_expense_on_liability_account_increases_balance(db_session, sample_user):
    spaylater = Account(
        user_id=sample_user.id,
        name="Shopee PayLater",
        account_type=AccountType.LIABILITY,
        current_balance=Decimal("0.00"),
    )
    cat = Category(
        user_id=sample_user.id,
        name="Elektronik",
        category_type=CategoryType.EXPENSE,
    )
    db_session.add_all([spaylater, cat])
    db_session.commit()

    service = LedgerService(db_session)
    service.record_expense(
        user_id=sample_user.id,
        account_id=spaylater.id,
        category_id=cat.id,
        amount=Decimal("150000.00"),
        description="Beli Mouse Logitech",
    )

    db_session.refresh(spaylater)
    assert spaylater.current_balance == Decimal("150000.00")


def test_transfer_to_liability_account_decreases_balance(db_session, sample_user):
    bca = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    spaylater = Account(
        user_id=sample_user.id,
        name="Shopee PayLater",
        account_type=AccountType.LIABILITY,
        current_balance=Decimal("300000.00"),
    )
    db_session.add_all([bca, spaylater])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_transfer(
        user_id=sample_user.id,
        from_account_id=bca.id,
        to_account_id=spaylater.id,
        amount=Decimal("300000.00"),
        description="Pelunasan Shopee PayLater",
    )

    db_session.refresh(bca)
    db_session.refresh(spaylater)
    assert bca.current_balance == Decimal("700000.00")
    assert spaylater.current_balance == Decimal("0.00")

    # Deleting transaction reverses it
    service.delete_transaction(user_id=sample_user.id, transaction_id=tx.id)

    db_session.refresh(bca)
    db_session.refresh(spaylater)
    assert bca.current_balance == Decimal("1000000.00")
    assert spaylater.current_balance == Decimal("300000.00")



def test_ledger_mutations_use_row_locking(db_session, sample_user):
    acc1 = Account(
        user_id=sample_user.id,
        name="Cash",
        account_type=AccountType.CASH,
        current_balance=Decimal("100000.00"),
    )
    acc2 = Account(
        user_id=sample_user.id,
        name="Bank",
        account_type=AccountType.BANK,
        current_balance=Decimal("50000.00"),
    )
    db_session.add_all([acc1, acc2])
    db_session.commit()

    ledger = LedgerService(db_session)

    # 1. record_expense uses with_for_update
    with patch.object(Query, "with_for_update", autospec=True, side_effect=Query.with_for_update) as spy_lock:
        tx_expense = ledger.record_expense(
            user_id=sample_user.id,
            account_id=acc1.id,
            category_id=None,
            amount=Decimal("10000.00"),
            description="Expense lock check",
        )
        assert spy_lock.call_count == 1

    # 2. record_income uses with_for_update
    with patch.object(Query, "with_for_update", autospec=True, side_effect=Query.with_for_update) as spy_lock:
        ledger.record_income(
            user_id=sample_user.id,
            account_id=acc1.id,
            category_id=None,
            amount=Decimal("20000.00"),
            description="Income lock check",
        )
        assert spy_lock.call_count == 1

    # 3. record_transfer locks both accounts with with_for_update
    with patch.object(Query, "with_for_update", autospec=True, side_effect=Query.with_for_update) as spy_lock:
        ledger.record_transfer(
            user_id=sample_user.id,
            from_account_id=acc1.id,
            to_account_id=acc2.id,
            amount=Decimal("15000.00"),
            description="Transfer lock check",
        )
        assert spy_lock.call_count == 2

    # 4. delete_transaction locks account rows with with_for_update
    with patch.object(Query, "with_for_update", autospec=True, side_effect=Query.with_for_update) as spy_lock:
        ledger.delete_transaction(user_id=sample_user.id, transaction_id=tx_expense.id)
        assert spy_lock.call_count >= 1


def test_record_transfer_deadlock_prevention_lock_ordering(db_session, sample_user):
    acc_a = Account(
        user_id=sample_user.id,
        name="Account Alpha",
        account_type=AccountType.BANK,
        current_balance=Decimal("100000.00"),
    )
    acc_b = Account(
        user_id=sample_user.id,
        name="Account Beta",
        account_type=AccountType.BANK,
        current_balance=Decimal("100000.00"),
    )
    db_session.add_all([acc_a, acc_b])
    db_session.commit()

    ledger = LedgerService(db_session)
    smaller_id, larger_id = sorted([acc_a.id, acc_b.id])

    # Case 1: from_account has larger_id, to_account has smaller_id
    ledger.record_transfer(
        user_id=sample_user.id,
        from_account_id=larger_id,
        to_account_id=smaller_id,
        amount=Decimal("10000.00"),
    )
    acc_smaller = db_session.query(Account).filter_by(id=smaller_id).one()
    acc_larger = db_session.query(Account).filter_by(id=larger_id).one()
    assert acc_smaller.current_balance == Decimal("110000.00")
    assert acc_larger.current_balance == Decimal("90000.00")

    # Case 2: from_account has smaller_id, to_account has larger_id
    ledger.record_transfer(
        user_id=sample_user.id,
        from_account_id=smaller_id,
        to_account_id=larger_id,
        amount=Decimal("5000.00"),
    )
    db_session.refresh(acc_smaller)
    db_session.refresh(acc_larger)
    assert acc_smaller.current_balance == Decimal("105000.00")
    assert acc_larger.current_balance == Decimal("95000.00")


def test_ledger_service_auto_commit_false_allows_rollback(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="GoPay",
        account_type=AccountType.EWALLET,
        current_balance=Decimal("100000.00"),
    )
    cat = Category(
        user_id=sample_user.id,
        name="Food",
        category_type=CategoryType.EXPENSE,
    )
    db_session.add_all([acc, cat])
    db_session.commit()

    service = LedgerService(db_session, auto_commit=False)
    service.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=cat.id,
        amount=Decimal("20000.00"),
        description="Lunch",
    )
    db_session.rollback()

    db_session.refresh(acc)
    assert acc.current_balance == Decimal("100000.00")
    assert db_session.query(Transaction).filter_by(user_id=sample_user.id).count() == 0


def test_update_transaction_row_locking_invoked(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="Cash",
        account_type=AccountType.CASH,
        current_balance=Decimal("100000.00"),
    )
    cat = Category(
        user_id=sample_user.id,
        name="Food",
        category_type=CategoryType.EXPENSE,
    )
    db_session.add_all([acc, cat])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=cat.id,
        amount=Decimal("20000.00"),
        description="Lunch",
    )

    with patch.object(Query, "with_for_update", autospec=True, side_effect=Query.with_for_update) as spy_lock:
        updated_tx = service.update_transaction(
            user_id=sample_user.id,
            transaction_id=tx.id,
            amount=Decimal("30000.00"),
            description="Updated Lunch",
            account_id=acc.id,
            category_id=cat.id,
        )
        assert updated_tx.description == "Updated Lunch"
        assert spy_lock.call_count >= 1


def test_record_expense_with_foreign_category_rejected(db_session, sample_user):
    user_a = User(
        email="user_a_expense@rezekify.local",
        password_hash="hash_a",
        full_name="User A",
    )
    user_b = User(
        email="user_b_expense@rezekify.local",
        password_hash="hash_b",
        full_name="User B",
    )
    db_session.add_all([user_a, user_b])
    db_session.commit()

    cat_a = Category(
        user_id=user_a.id,
        name="Category User A",
        category_type=CategoryType.EXPENSE,
    )
    acc_b = Account(
        user_id=user_b.id,
        name="Account User B",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    db_session.add_all([cat_a, acc_b])
    db_session.commit()

    service = LedgerService(db_session)
    with pytest.raises(ValueError, match="Kategori tidak ditemukan atau tidak dapat diakses."):
        service.record_expense(
            user_id=user_b.id,
            account_id=acc_b.id,
            category_id=cat_a.id,
            amount=Decimal("50000.00"),
            description="Illegal category expense",
        )


def test_record_income_with_foreign_category_rejected(db_session, sample_user):
    user_a = User(
        email="user_a_income@rezekify.local",
        password_hash="hash_a",
        full_name="User A",
    )
    user_b = User(
        email="user_b_income@rezekify.local",
        password_hash="hash_b",
        full_name="User B",
    )
    db_session.add_all([user_a, user_b])
    db_session.commit()

    cat_a = Category(
        user_id=user_a.id,
        name="Category User A",
        category_type=CategoryType.INCOME,
    )
    acc_b = Account(
        user_id=user_b.id,
        name="Account User B",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    db_session.add_all([cat_a, acc_b])
    db_session.commit()

    service = LedgerService(db_session)
    with pytest.raises(ValueError, match="Kategori tidak ditemukan atau tidak dapat diakses."):
        service.record_income(
            user_id=user_b.id,
            account_id=acc_b.id,
            category_id=cat_a.id,
            amount=Decimal("100000.00"),
            description="Illegal category income",
        )


def test_record_expense_with_vault_id(db_session, sample_user):
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    vault = Vault(
        user_id=sample_user.id,
        name="Listrik PLN",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("200000.00"),
    )
    db_session.add_all([acc, vault])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("200000.00"),
        description="Token Listrik",
        vault_id=vault.id,
    )
    debit_entry = [e for e in tx.ledger_entries if e.entry_type == EntryType.DEBIT][0]
    assert debit_entry.vault_id == vault.id


def test_update_transaction_preserves_vault_id(db_session, sample_user):
    # Review Focus 5: update_transaction preserves debit entry vault_id
    acc = Account(
        user_id=sample_user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("500000.00"),
    )
    vault = Vault(
        user_id=sample_user.id,
        name="BPJS",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("100000.00"),
    )
    db_session.add_all([acc, vault])
    db_session.commit()

    service = LedgerService(db_session)
    tx = service.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("100000.00"),
        description="BPJS Kesehatan",
        vault_id=vault.id,
    )

    updated_tx = service.update_transaction(
        user_id=sample_user.id,
        transaction_id=tx.id,
        amount=Decimal("105000.00"),
        description="BPJS Kesehatan + Admin",
        account_id=acc.id,
    )
    debit_entry = [e for e in updated_tx.ledger_entries if e.entry_type == EntryType.DEBIT][0]
    assert debit_entry.vault_id == vault.id


@pytest.mark.parametrize("auto_commit", [True, False])
def test_liability_income_update_delete_are_exact_inverses(db_session, sample_user, auto_commit):
    acc = Account(user_id=sample_user.id, name="Debt", account_type=AccountType.LIABILITY,
                  current_balance=Decimal("1000.00"))
    db_session.add(acc)
    db_session.commit()
    service = LedgerService(db_session, auto_commit=auto_commit)
    tx = service.record_income(sample_user.id, acc.id, None, Decimal("100.00"), "Payment")
    assert acc.current_balance == Decimal("900.00")
    for amount in (Decimal("100.00"), Decimal("120.00")):
        if amount == Decimal("120.00"):
            tx = service.update_transaction(sample_user.id, tx.id, amount, "Updated payment")
            assert acc.current_balance == Decimal("880.00")
        assert len(tx.ledger_entries) == 2
        assert sum(e.amount for e in tx.ledger_entries if e.entry_type == EntryType.DEBIT) == amount
        assert sum(e.amount for e in tx.ledger_entries if e.entry_type == EntryType.CREDIT) == amount
    assert service.delete_transaction(sample_user.id, tx.id)
    assert acc.current_balance == Decimal("1000.00")
    assert db_session.query(LedgerEntry).count() == 0


def test_stale_session_update_and_delete_use_current_snapshot(db_engine, db_session, sample_user):
    user_id = sample_user.id
    acc = Account(user_id=user_id, name="Cash", account_type=AccountType.CASH,
                  current_balance=Decimal("1000.00"))
    db_session.add(acc)
    db_session.commit()
    tx = LedgerService(db_session).record_expense(user_id, acc.id, None, Decimal("100.00"), "Original")
    account_id, transaction_id = acc.id, tx.id
    with Session(db_engine, expire_on_commit=False) as session_a, Session(db_engine, expire_on_commit=False) as session_b:
        tx_a = session_a.get(Transaction, transaction_id)
        tx_b = session_b.get(Transaction, transaction_id)
        account_a = session_a.get(Account, account_id)
        account_b = session_b.get(Account, account_id)
        assert {e.amount for e in tx_a.ledger_entries} == {Decimal("100.00")}
        assert {e.amount for e in tx_b.ledger_entries} == {Decimal("100.00")}
        assert account_a.current_balance == account_b.current_balance == Decimal("900.00")
        LedgerService(session_a).update_transaction(user_id, transaction_id, Decimal("120.00"), "Session A")
        assert {e.amount for e in tx_a.ledger_entries} == {Decimal("120.00")}
        assert account_a.current_balance == Decimal("880.00")
        LedgerService(session_b).update_transaction(user_id, transaction_id, Decimal("130.00"), "Session B")
        assert account_b.current_balance == Decimal("870.00")
        assert {e.amount for e in tx_b.ledger_entries} == {Decimal("130.00")}
        assert LedgerService(session_a).delete_transaction(user_id, transaction_id)
        assert account_a.current_balance == Decimal("1000.00")
        assert session_a.query(Transaction).filter_by(id=transaction_id).count() == 0
        assert session_a.query(LedgerEntry).filter_by(transaction_id=transaction_id).count() == 0


@pytest.mark.parametrize("kind,expected", [
    ("expense", Decimal("1300.00")),
    ("income", Decimal("1100.00")),
    ("transfer", Decimal("1300.00")),
])
def test_posting_refreshes_preloaded_account_balance_and_type(db_engine, db_session, sample_user, kind, expected):
    user_id = sample_user.id
    acc = Account(user_id=user_id, name="Changed account", account_type=AccountType.BANK,
                  current_balance=Decimal("1000.00"))
    other = Account(user_id=user_id, name="Destination", account_type=AccountType.CASH,
                    current_balance=Decimal("500.00"))
    db_session.add_all([acc, other])
    db_session.commit()
    account_id, other_id = acc.id, other.id
    with Session(db_engine) as stale:
        loaded = stale.get(Account, account_id)
        destination = stale.get(Account, other_id)
        assert loaded.current_balance == Decimal("1000.00")
        assert loaded.account_type == AccountType.BANK
        acc.account_type = AccountType.LIABILITY
        acc.current_balance = Decimal("1200.00")
        other.current_balance = Decimal("600.00")
        db_session.commit()
        service = LedgerService(stale, auto_commit=False)
        if kind == "transfer":
            service.record_transfer(user_id, account_id, other_id, Decimal("100.00"))
            assert destination.current_balance == Decimal("700.00")
        else:
            getattr(service, f"record_{kind}")(user_id, account_id, None, Decimal("100.00"), "New post")
        assert loaded.current_balance == expected
        assert loaded.account_type == AccountType.LIABILITY
        stale.rollback()
        assert loaded.current_balance == Decimal("1200.00")


@pytest.mark.parametrize("kind", ["expense", "income"])
@pytest.mark.parametrize("auto_commit", [True, False])
def test_create_rejects_category_type_changed_in_another_session(db_engine, db_session, sample_user, kind, auto_commit):
    user_id = sample_user.id
    matching_type = CategoryType.EXPENSE if kind == "expense" else CategoryType.INCOME
    changed_type = CategoryType.INCOME if kind == "expense" else CategoryType.EXPENSE
    acc = Account(user_id=user_id, name="Cash", account_type=AccountType.CASH,
                  current_balance=Decimal("1000.00"))
    category = Category(user_id=user_id, name="Changed category", category_type=matching_type)
    db_session.add_all([acc, category])
    db_session.commit()
    account_id, category_id = acc.id, category.id
    with Session(db_engine) as stale:
        loaded_category = stale.get(Category, category_id)
        loaded_account = stale.get(Account, account_id)
        assert loaded_category.category_type == matching_type
        category.category_type = changed_type
        db_session.commit()
        assert loaded_category.category_type == matching_type
        service = LedgerService(stale, auto_commit=auto_commit)
        with pytest.raises(ValueError, match="Jenis kategori"):
            getattr(service, f"record_{kind}")(
                user_id, account_id, category_id, Decimal("100.00"), "Rejected stale category")
        assert loaded_category.category_type == changed_type
        assert loaded_account.current_balance == Decimal("1000.00")
        assert stale.query(Transaction).filter_by(user_id=user_id).count() == 0
        assert stale.query(LedgerEntry).filter_by(user_id=user_id).count() == 0
        stale.rollback()
        assert loaded_account.current_balance == Decimal("1000.00")
        assert stale.query(Transaction).filter_by(user_id=user_id).count() == 0
        assert stale.query(LedgerEntry).filter_by(user_id=user_id).count() == 0


@pytest.mark.parametrize("operation", ["update", "delete"])
def test_transaction_lock_precedes_snapshot_and_sorted_account_locks(db_session, sample_user, operation):
    user_id = sample_user.id
    accounts = [Account(id=UUID(int=i), user_id=user_id, name=str(i), account_type=AccountType.BANK,
                        current_balance=Decimal("1000.00")) for i in (1, 2, 3)]
    db_session.add_all(accounts)
    db_session.commit()
    service = LedgerService(db_session)
    tx = service.record_transfer(user_id, UUID(int=3), UUID(int=2), Decimal("100.00"))
    tx_id = tx.id
    assert len(tx.ledger_entries) == 2  # A loaded collection must not bypass a fresh snapshot.
    statements = []

    def capture(state):
        if state.is_select:
            statements.append((state.statement, state.is_relationship_load))

    event.listen(db_session, "do_orm_execute", capture)
    try:
        service.auto_commit = False
        if operation == "update":
            service.update_transaction(user_id, tx_id, Decimal("120.00"), "Moved",
                                       from_account_id=UUID(int=1), to_account_id=UUID(int=2))
        else:
            service.delete_transaction(user_id, tx_id)
    finally:
        event.remove(db_session, "do_orm_execute", capture)

    compiled = [(statement.compile(dialect=postgresql.dialect()), relationship)
                for statement, relationship in statements]
    tx_locks = [(i, sql) for i, (sql, _) in enumerate(compiled)
                if "FROM transactions" in str(sql) and "FOR UPDATE" in str(sql)]
    assert len(tx_locks) == 1, "Tenant transaction must be locked before loading its ledger snapshot"
    tx_index, tx_sql = tx_locks[0]
    assert "transactions.user_id =" in str(tx_sql) and user_id in tx_sql.params.values()
    assert "transactions.id =" in str(tx_sql) and tx_id in tx_sql.params.values()
    ledger_indices = [i for i, (sql, _) in enumerate(compiled) if "FROM ledger_entries" in str(sql)]
    assert ledger_indices and tx_index < min(ledger_indices)
    account_locks = [(i, sql) for i, (sql, _) in enumerate(compiled)
                     if "FROM accounts" in str(sql) and "FOR UPDATE" in str(sql)]
    expected_ids = [UUID(int=i) for i in ((1, 2, 3) if operation == "update" else (2, 3))]
    assert [sql.params["id_1"] for _, sql in account_locks] == expected_ids
    for index, sql in account_locks:
        assert min(ledger_indices) < index
        assert "accounts.user_id =" in str(sql) and user_id in sql.params.values()


@pytest.mark.parametrize("kind", ["expense", "income"])
@pytest.mark.parametrize("foreign", [False, True])
@pytest.mark.parametrize("auto_commit", [True, False])
def test_category_type_mismatch_rejected_on_create_and_update(db_session, sample_user, kind, foreign, auto_commit):
    user_id = sample_user.id
    other = User(email="foreign-category@rezekify.local", password_hash="test", full_name="Other")
    db_session.add(other)
    db_session.flush()
    acc = Account(user_id=user_id, name="Cash", account_type=AccountType.CASH,
                  current_balance=Decimal("1000.00"))
    matching_type = CategoryType.EXPENSE if kind == "expense" else CategoryType.INCOME
    category = Category(user_id=other.id if foreign else user_id, name="Invalid category",
                        category_type=matching_type if foreign else
                        (CategoryType.INCOME if kind == "expense" else CategoryType.EXPENSE))
    db_session.add_all([acc, category])
    db_session.commit()
    tx = getattr(LedgerService(db_session), f"record_{kind}")(user_id, acc.id, None, Decimal("100.00"), "Original")
    tx_id, category_id, account_id = tx.id, category.id, acc.id
    service = LedgerService(db_session, auto_commit=auto_commit)

    def snapshot():
        return (acc.current_balance, tx.description, tx.transaction_date,
                [(e.id, e.account_id, e.category_id, e.entry_type, e.amount)
                 for e in db_session.query(LedgerEntry).order_by(LedgerEntry.id)],
                db_session.query(Transaction).count())

    before = snapshot()
    with pytest.raises(ValueError, match="[Kk]ategori"):
        getattr(service, f"record_{kind}")(user_id, account_id, category_id, Decimal("40.00"), "Rejected")
    assert snapshot() == before
    db_session.rollback()
    assert snapshot() == before
    with pytest.raises(ValueError, match="[Kk]ategori"):
        service.update_transaction(user_id, tx_id, Decimal("120.00"), "Rejected", category_id=category_id)
    assert snapshot() == before  # Rejection must not require a rollback to undo a reversal.
    db_session.rollback()
    assert snapshot() == before
    # Uncategorized posts remain valid, including caller-controlled rollback.
    updated = service.update_transaction(user_id, tx_id, Decimal("120.00"), "Uncategorized")
    assert all(e.category_id is None for e in updated.ledger_entries)
    assert acc.current_balance == Decimal("880.00" if kind == "expense" else "1120.00")
    if not auto_commit:
        db_session.rollback()
        assert snapshot() == before


@pytest.mark.parametrize("target", ["account", "vault", "type", "transfer"])
def test_invalid_update_target_does_not_reverse_balance(db_session, sample_user, target):
    acc = Account(user_id=sample_user.id, name="Cash", account_type=AccountType.CASH,
                  current_balance=Decimal("1000.00"))
    db_session.add(acc)
    db_session.commit()
    tx = LedgerService(db_session).record_expense(sample_user.id, acc.id, None, Decimal("100.00"), "Original")
    old_entries = [(e.id, e.amount) for e in tx.ledger_entries]
    invalid = {
        "account": {"account_id": UUID(int=99)},
        "vault": {"vault_id": UUID(int=99)},
        "type": {"transaction_type": "UNKNOWN"},
        "transfer": {"transaction_type": "TRANSFER", "from_account_id": acc.id, "to_account_id": acc.id},
    }[target]
    with pytest.raises(ValueError):
        LedgerService(db_session, auto_commit=False).update_transaction(
            sample_user.id, tx.id, Decimal("120.00"), "Rejected", **invalid)
    assert acc.current_balance == Decimal("900.00")
    assert tx.description == "Original"
    assert [(e.id, e.amount) for e in tx.ledger_entries] == old_entries
