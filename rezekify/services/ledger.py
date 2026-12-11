"""Deterministic Double-Entry Accounting Core & Ledger Services."""

from datetime import datetime
from decimal import Decimal
from typing import Optional
from uuid import UUID

from sqlalchemy import update
from sqlalchemy.orm import Session, selectinload

from rezekify.db.models import (
    Account,
    AccountType,
    Category,
    EntryType,
    LedgerEntry,
    Transaction,
    Vault,
    VaultType,
)
from rezekify.services.runway import RunwayService
from rezekify.services.vault_reconciliation import (
    VaultReconciliationResult,
    VaultReconciliationService,
)


class LedgerService:
    """Provides deterministic financial ledger transaction operations."""

    def __init__(self, db: Session, auto_commit: bool = True):
        self.db = db
        self.auto_commit = auto_commit

    def _adjust_balance(self, account: Account, delta: Decimal) -> None:
        """Atomically adjust a balance in SQL so concurrent writers cannot
        lose updates through read-modify-write, on PostgreSQL or SQLite."""
        self.db.execute(
            update(Account)
            .where(Account.id == account.id)
            .values(current_balance=Account.current_balance + delta)
            .execution_options(synchronize_session=False)
        )
        self.db.expire(account, ["current_balance"])

    def _maybe_commit(self) -> None:
        # ponytail: auto-commit hook; callers disable to manage multi-service UnitOfWork transactions.
        if self.auto_commit:
            self.db.commit()

    def record_expense(
        self,
        user_id: UUID,
        account_id: UUID,
        category_id: Optional[UUID],
        amount: Decimal,
        description: str,
        source_channel: str = "WEB_AI",
        raw_input_text: Optional[str] = None,
        receipt_image_url: Optional[str] = None,
        transaction_date: Optional[datetime] = None,
        vault_id: Optional[UUID] = None,
    ) -> Transaction:
        """Records an expense transaction with balanced debit/credit entries."""
        if amount <= 0:
            raise ValueError("Nominal transaksi harus lebih besar dari 0.")

        account = (
            self.db.query(Account)
            .filter_by(id=account_id, user_id=user_id)
            .with_for_update()
            .populate_existing()
            .one()
        )

        if category_id:
            cat = (
                self.db.query(Category)
                .filter_by(id=category_id, user_id=user_id)
                .populate_existing()
                .one_or_none()
            )
            if not cat:
                raise ValueError("Kategori tidak ditemukan atau tidak dapat diakses.")
            if cat.category_type != "EXPENSE":
                raise ValueError("Jenis kategori harus sesuai dengan transaksi pengeluaran.")
        self._adjust_balance(
            account, amount if account.account_type == AccountType.LIABILITY else -amount
        )

        tx = Transaction(
            user_id=user_id,
            description=description,
            raw_input_text=raw_input_text,
            receipt_image_url=receipt_image_url,
            source_channel=source_channel,
        )
        if transaction_date:
            tx.transaction_date = transaction_date
        self.db.add(tx)
        self.db.flush()

        debit_entry = LedgerEntry(
            transaction_id=tx.id,
            user_id=user_id,
            category_id=category_id,
            vault_id=vault_id,
            entry_type=EntryType.DEBIT,
            amount=amount,
        )
        credit_entry = LedgerEntry(
            transaction_id=tx.id,
            user_id=user_id,
            account_id=account.id,
            entry_type=EntryType.CREDIT,
            amount=amount,
        )
        self.db.add_all([debit_entry, credit_entry])
        self.db.flush()
        self._maybe_commit()
        if self.auto_commit:
            self.db.refresh(tx)
        RunwayService.clear_cache(user_id=user_id)
        return tx

    def record_income(
        self,
        user_id: UUID,
        account_id: UUID,
        category_id: Optional[UUID],
        amount: Decimal,
        description: str,
        source_channel: str = "WEB_AI",
        transaction_date: Optional[datetime] = None,
    ) -> Transaction:
        """Records an income transaction with balanced debit/credit entries."""
        if amount <= 0:
            raise ValueError("Nominal transaksi harus lebih besar dari 0.")

        account = (
            self.db.query(Account)
            .filter_by(id=account_id, user_id=user_id)
            .with_for_update()
            .populate_existing()
            .one()
        )

        if category_id:
            cat = (
                self.db.query(Category)
                .filter_by(id=category_id, user_id=user_id)
                .populate_existing()
                .one_or_none()
            )
            if not cat:
                raise ValueError("Kategori tidak ditemukan atau tidak dapat diakses.")
            if cat.category_type != "INCOME":
                raise ValueError("Jenis kategori harus sesuai dengan transaksi pemasukan.")
        self._adjust_balance(
            account, -amount if account.account_type == AccountType.LIABILITY else amount
        )

        tx = Transaction(
            user_id=user_id,
            description=description,
            source_channel=source_channel,
        )
        if transaction_date:
            tx.transaction_date = transaction_date
        self.db.add(tx)
        self.db.flush()

        debit_entry = LedgerEntry(
            transaction_id=tx.id,
            user_id=user_id,
            account_id=account.id,
            entry_type=EntryType.DEBIT,
            amount=amount,
        )
        credit_entry = LedgerEntry(
            transaction_id=tx.id,
            user_id=user_id,
            category_id=category_id,
            entry_type=EntryType.CREDIT,
            amount=amount,
        )
        self.db.add_all([debit_entry, credit_entry])
        self.db.flush()
        self._maybe_commit()
        if self.auto_commit:
            self.db.refresh(tx)
        RunwayService.clear_cache(user_id=user_id)
        return tx

    def record_transfer(
        self,
        user_id: UUID,
        from_account_id: UUID,
        to_account_id: UUID,
        amount: Decimal,
        description: str = "Transfer Antar Rekening",
        transaction_date: Optional[datetime] = None,
    ) -> Transaction:
        """Records a balance transfer between two accounts with balanced entries."""
        if amount <= 0:
            raise ValueError("Nominal transaksi harus lebih besar dari 0.")
        if from_account_id == to_account_id:
            raise ValueError("Rekening asal dan rekening tujuan tidak boleh sama.")

        first_id, second_id = (
            (from_account_id, to_account_id)
            if from_account_id < to_account_id
            else (to_account_id, from_account_id)
        )
        acc1 = (
            self.db.query(Account)
            .filter_by(id=first_id, user_id=user_id)
            .with_for_update()
            .populate_existing()
            .one()
        )
        acc2 = (
            self.db.query(Account)
            .filter_by(id=second_id, user_id=user_id)
            .with_for_update()
            .populate_existing()
            .one()
        )
        from_acc = acc1 if acc1.id == from_account_id else acc2
        to_acc = acc2 if acc2.id == to_account_id else acc1

        self._adjust_balance(
            from_acc, amount if from_acc.account_type == AccountType.LIABILITY else -amount
        )
        self._adjust_balance(
            to_acc, -amount if to_acc.account_type == AccountType.LIABILITY else amount
        )

        tx = Transaction(
            user_id=user_id,
            description=description,
            source_channel="WEB_MANUAL",
        )
        if transaction_date:
            tx.transaction_date = transaction_date
        self.db.add(tx)
        self.db.flush()

        credit_entry = LedgerEntry(
            transaction_id=tx.id,
            user_id=user_id,
            account_id=from_acc.id,
            entry_type=EntryType.CREDIT,
            amount=amount,
        )
        debit_entry = LedgerEntry(
            transaction_id=tx.id,
            user_id=user_id,
            account_id=to_acc.id,
            entry_type=EntryType.DEBIT,
            amount=amount,
        )
        self.db.add_all([credit_entry, debit_entry])
        self.db.flush()
        self._maybe_commit()
        if self.auto_commit:
            self.db.refresh(tx)
        RunwayService.clear_cache(user_id=user_id)
        return tx

    def delete_transaction(self, user_id: UUID, transaction_id: UUID) -> bool:
        """Reverses account balances and removes transaction with cascading ledger entries."""
        tx = (
            self.db.query(Transaction)
            .filter_by(id=transaction_id, user_id=user_id)
            .with_for_update()
            .populate_existing()
            .options(selectinload(Transaction.ledger_entries))
            .one()
        )
        accounts = {
            account_id: (
                self.db.query(Account)
                .filter_by(id=account_id, user_id=user_id)
                .with_for_update()
                .populate_existing()
                .one()
            )
            for account_id in sorted({e.account_id for e in tx.ledger_entries if e.account_id})
        }

        for entry in tx.ledger_entries:
            if entry.account_id:
                acc = accounts[entry.account_id]
                if acc.account_type == AccountType.LIABILITY:
                    if entry.entry_type == EntryType.CREDIT:
                        acc.current_balance -= entry.amount
                    elif entry.entry_type == EntryType.DEBIT:
                        acc.current_balance += entry.amount
                else:
                    if entry.entry_type == EntryType.CREDIT:
                        acc.current_balance += entry.amount
                    elif entry.entry_type == EntryType.DEBIT:
                        acc.current_balance -= entry.amount

        self.db.delete(tx)
        self.db.flush()
        self._maybe_commit()
        RunwayService.clear_cache(user_id=user_id)
        return True

    def update_transaction(
        self,
        user_id: UUID,
        transaction_id: UUID,
        amount: Decimal,
        description: str,
        account_id: Optional[UUID] = None,
        category_id: Optional[UUID] = None,
        to_account_id: Optional[UUID] = None,
        transaction_date: Optional[datetime] = None,
        transaction_type: Optional[str] = None,
        from_account_id: Optional[UUID] = None,
        vault_id: Optional[UUID] = None,
    ) -> Transaction:
        """Deterministically updates an existing transaction using reversal and re-post pattern.

        Locks the current snapshot and validates targets before reversing balances,
        then posts new balanced debit/credit entries atomically.
        """
        if amount <= 0:
            raise ValueError("Nominal transaksi harus lebih besar dari 0.")

        # Lock the tenant transaction before refreshing its ledger collection.
        tx = (
            self.db.query(Transaction)
            .filter_by(id=transaction_id, user_id=user_id)
            .with_for_update()
            .populate_existing()
            .options(selectinload(Transaction.ledger_entries))
            .one()
        )

        # Determine transaction type from the current snapshot.
        if transaction_type:
            tt = transaction_type.upper()
        else:
            acc_entries = [e for e in tx.ledger_entries if e.account_id is not None]
            if len(acc_entries) >= 2:
                tt = "TRANSFER"
            elif len(acc_entries) == 1:
                if acc_entries[0].entry_type == EntryType.CREDIT:
                    tt = "EXPENSE"
                else:
                    tt = "INCOME"
            else:
                tt = "EXPENSE"

        # Validate every target before reversing any balances.
        if not account_id and tt in ("EXPENSE", "INCOME"):
            for entry in tx.ledger_entries:
                if entry.account_id:
                    account_id = entry.account_id
                    break

        if not category_id and tt in ("EXPENSE", "INCOME"):
            for entry in tx.ledger_entries:
                if entry.category_id:
                    category_id = entry.category_id
                    break

        existing_vault_id = next(
            (e.vault_id for e in tx.ledger_entries if e.entry_type == EntryType.DEBIT and e.vault_id is not None),
            None,
        )
        if vault_id is not None:
            v = (
                self.db.query(Vault)
                .filter_by(id=vault_id, user_id=user_id)
                .one_or_none()
            )
            if not v or v.vault_type != VaultType.FIXED_BILL:
                raise ValueError("Rencana tagihan tidak ditemukan atau tidak dapat diakses.")
            target_vault_id = vault_id
        else:
            target_vault_id = existing_vault_id

        account_ids = {e.account_id for e in tx.ledger_entries if e.account_id}
        if tt in ("EXPENSE", "INCOME"):
            if not account_id:
                tx_label = "pengeluaran" if tt == "EXPENSE" else "pemasukan"
                raise ValueError(f"Rekening wajib dipilih untuk transaksi {tx_label}.")
            account_ids.add(account_id)
            if category_id:
                cat = (
                    self.db.query(Category)
                    .filter_by(id=category_id, user_id=user_id)
                    .populate_existing()
                    .one_or_none()
                )
                if not cat:
                    raise ValueError("Kategori tidak ditemukan atau tidak dapat diakses.")
                if cat.category_type != tt:
                    raise ValueError("Jenis kategori harus sesuai dengan jenis transaksi.")
        elif tt == "TRANSFER":
            from_account_id = from_account_id or account_id
            if not from_account_id or not to_account_id:
                raise ValueError("Rekening asal dan rekening tujuan wajib diisi untuk transfer.")
            if from_account_id == to_account_id:
                raise ValueError("Rekening asal dan rekening tujuan tidak boleh sama.")
            account_ids.update((from_account_id, to_account_id))
        else:
            raise ValueError(f"Jenis transaksi tidak didukung: {transaction_type}.")

        # Lock the union of old/new accounts once, in the same order as transfers.
        accounts = {}
        for impacted_id in sorted(account_ids):
            acc = (
                self.db.query(Account)
                .filter_by(id=impacted_id, user_id=user_id)
                .with_for_update()
                .populate_existing()
                .one_or_none()
            )
            if not acc:
                raise ValueError("Rekening tidak ditemukan atau tidak dapat diakses.")
            accounts[impacted_id] = acc

        for entry in tx.ledger_entries:
            if entry.account_id:
                acc = accounts[entry.account_id]
                if acc.account_type == AccountType.LIABILITY:
                    if entry.entry_type == EntryType.CREDIT:
                        acc.current_balance -= entry.amount
                    elif entry.entry_type == EntryType.DEBIT:
                        acc.current_balance += entry.amount
                else:
                    if entry.entry_type == EntryType.CREDIT:
                        acc.current_balance += entry.amount
                    elif entry.entry_type == EntryType.DEBIT:
                        acc.current_balance -= entry.amount

        new_entries: list[LedgerEntry] = []

        if tt == "EXPENSE":
            new_acc = accounts[account_id]
            if new_acc.account_type == AccountType.LIABILITY:
                new_acc.current_balance += amount
            else:
                new_acc.current_balance -= amount

            new_entries = [
                LedgerEntry(
                    transaction_id=tx.id,
                    user_id=user_id,
                    category_id=category_id,
                    vault_id=target_vault_id,
                    entry_type=EntryType.DEBIT,
                    amount=amount,
                ),
                LedgerEntry(
                    transaction_id=tx.id,
                    user_id=user_id,
                    account_id=new_acc.id,
                    entry_type=EntryType.CREDIT,
                    amount=amount,
                ),
            ]

        elif tt == "INCOME":
            new_acc = accounts[account_id]
            if new_acc.account_type == AccountType.LIABILITY:
                new_acc.current_balance -= amount
            else:
                new_acc.current_balance += amount

            new_entries = [
                LedgerEntry(
                    transaction_id=tx.id,
                    user_id=user_id,
                    account_id=new_acc.id,
                    entry_type=EntryType.DEBIT,
                    amount=amount,
                ),
                LedgerEntry(
                    transaction_id=tx.id,
                    user_id=user_id,
                    category_id=category_id,
                    entry_type=EntryType.CREDIT,
                    amount=amount,
                ),
            ]

        elif tt == "TRANSFER":
            from_acc = accounts[from_account_id]
            to_acc = accounts[to_account_id]
            if from_acc.account_type == AccountType.LIABILITY:
                from_acc.current_balance += amount
            else:
                from_acc.current_balance -= amount

            if to_acc.account_type == AccountType.LIABILITY:
                to_acc.current_balance -= amount
            else:
                to_acc.current_balance += amount

            new_entries = [
                LedgerEntry(
                    transaction_id=tx.id,
                    user_id=user_id,
                    account_id=from_acc.id,
                    entry_type=EntryType.CREDIT,
                    amount=amount,
                ),
                LedgerEntry(
                    transaction_id=tx.id,
                    user_id=user_id,
                    account_id=to_acc.id,
                    entry_type=EntryType.DEBIT,
                    amount=amount,
                ),
            ]
        # Replace the collection as well as persisted entries for caller-owned units of work.
        tx.ledger_entries.clear()
        self.db.flush()
        tx.ledger_entries.extend(new_entries)

        # Update metadata and transaction timestamp
        tx.description = description
        if transaction_date is not None:
            tx.transaction_date = transaction_date

        self.db.flush()
        self._maybe_commit()
        if self.auto_commit:
            self.db.refresh(tx)
        RunwayService.clear_cache(user_id=user_id)
        return tx

    def reconcile_fixed_bill_vault(
        self,
        user_id: UUID,
        vault: Vault,
        transaction: Transaction,
        amount: Decimal,
    ) -> VaultReconciliationResult:
        """Reconciles a FIXED_BILL vault against a transaction and settles commitment."""
        result = VaultReconciliationService(self.db).reconcile_fixed_bill_vault(
            user_id=user_id,
            vault=vault,
            transaction=transaction,
            amount=amount,
        )
        self._maybe_commit()
        return result
