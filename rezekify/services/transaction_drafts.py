"""Confirmation drafts: the trust boundary between LLM proposals and the ledger.

The model may only propose structured arguments. create_draft() runs the
semantic validation gate (positive amount, account and category must exist
in the user's own lists, ambiguous matches rejected) and stores a PENDING
draft that touches no balance, ledger entry, runway, or vault. Only an
explicit user confirmation converts a draft into exactly one transaction.
"""

import json
import math
import re
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID

from sqlalchemy.orm import Session

from rezekify.db.models import (
    Account,
    Category,
    CategoryType,
    DraftStatus,
    Transaction,
    TransactionDraft,
)
from rezekify.services.ledger import LedgerService
from rezekify.services.vault_reconciliation import VaultReconciliationService

LARGE_AMOUNT_THRESHOLD = Decimal("50000000")
VALID_ACTIONS = ("expense", "income", "transfer")


class DraftValidationError(ValueError):
    """Semantic gate rejection with a user-facing reason."""


def _clean_name(name: Optional[str]) -> str:
    return (name or "").replace("%", "").replace("_", "").strip()


def _resolve_account(
    db: Session,
    user_id: UUID,
    name: Optional[str],
    label: str,
    create_missing: bool = False,
) -> Account:
    cleaned = _clean_name(name)
    if not cleaned:
        raise DraftValidationError(
            f"{label} wajib disebutkan. Transaksi tidak dicatat dan akun tidak ditebak."
        )
    exact = (
        db.query(Account)
        .filter(Account.user_id == user_id, Account.is_active.is_(True), Account.name.ilike(cleaned))
        .all()
    )
    if len(exact) == 1:
        return exact[0]
    if len(exact) > 1:
        raise DraftValidationError(f"{label} '{cleaned}' ambigu, ada lebih dari satu akun bernama sama.")
    partial = (
        db.query(Account)
        .filter(Account.user_id == user_id, Account.is_active.is_(True), Account.name.ilike(f"%{cleaned}%"))
        .all()
    )
    if len(partial) == 1 and not create_missing:
        return partial[0]
    if partial:
        # Extraction creating accounts must never silently merge a
        # similar name into an existing account (Syariah -> BCA
        # Syariah); the chat path keeps its partial-match behavior.
        names = ", ".join(sorted(a.name for a in partial))
        raise DraftValidationError(
            f"{label} '{cleaned}' ambigu, mirip dengan akun: {names}. Sebutkan nama akun yang persis."
        )
    if create_missing:
        # Extraction paths (receipt/voice) have no tool loop, so the
        # deterministic backend creates the named funding account
        # here -- zero balance, validated, user-scoped -- instead of
        # failing the draft. Only the extraction's account field
        # reaches this point, never a merchant name; similar names
        # (BCA vs BCA Syariah) still reject above via partial match
        # or SimilarAccountError below.
        from rezekify.services.accounts import (
            AccountValidationError,
            create_account_idempotent,
        )

        try:
            account, _created = create_account_idempotent(db, user_id, cleaned)
        except AccountValidationError as exc:
            raise DraftValidationError(str(exc))
        return account
    raise DraftValidationError(
        f"{label} '{cleaned}' tidak ditemukan di daftar akun Anda. "
        "Transaksi tidak dicatat; panggil tool create_account untuk membuat "
        "akunnya, lalu ulangi record_transaction."
    )


def _resolve_category(
    db: Session,
    user_id: UUID,
    name: Optional[str],
    cat_type: CategoryType,
    create_missing: bool = False,
) -> Category:
    cleaned = _clean_name(name)
    if not cleaned:
        raise DraftValidationError(
            "Kategori wajib disebutkan. Transaksi tidak dicatat dan kategori tidak ditebak."
        )
    exact = (
        db.query(Category)
        .filter(
            Category.user_id == user_id,
            Category.category_type == cat_type,
            Category.name.ilike(cleaned),
        )
        .all()
    )
    if len(exact) == 1:
        return exact[0]
    if len(exact) > 1:
        raise DraftValidationError(f"Kategori '{cleaned}' ambigu, ada lebih dari satu kategori bernama sama.")
    partial = (
        db.query(Category)
        .filter(
            Category.user_id == user_id,
            Category.category_type == cat_type,
            Category.name.ilike(f"%{cleaned}%"),
        )
        .all()
    )
    if len(partial) == 1:
        return partial[0]
    if len(partial) > 1:
        names = ", ".join(sorted(c.name for c in partial))
        raise DraftValidationError(
            f"Kategori '{cleaned}' ambigu, cocok dengan beberapa kategori: {names}. Sebutkan kategori yang persis."
        )
    if create_missing:
        # Extraction paths (receipt/voice) have no tool loop, so the
        # deterministic backend creates the named category here --
        # after the account gate already passed -- instead of
        # failing the draft. Validated and user-scoped. Ambiguous
        # names above still reject.
        from rezekify.services.categories import (
            CategoryValidationError,
            create_category_idempotent,
        )

        try:
            category, _created = create_category_idempotent(
                db, user_id, cleaned, cat_type
            )
        except CategoryValidationError as exc:
            raise DraftValidationError(str(exc))
        return category
    raise DraftValidationError(
        f"Kategori '{cleaned}' tidak ditemukan di daftar kategori Anda. "
        "Transaksi tidak dicatat; panggil tool create_category untuk membuat "
        "kategorinya, lalu ulangi record_transaction."
    )


# Indonesian amount formats an LLM may emit as a string: "20.000" /
# "1.500.000" (dot thousands), "20.000,50" / "20000,50" (comma
# decimal), plain "20000" / "20000.50", optional "Rp" prefix.
_AMOUNT_THOUSANDS_RE = re.compile(r"^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$")
_AMOUNT_COMMA_THOUSANDS_RE = re.compile(r"^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$")
_AMOUNT_COMMA_RE = re.compile(r"^\d+(?:,\d{1,2})?$")
_AMOUNT_DOT_RE = re.compile(r"^\d+\.\d{1,2}$")
MAX_DRAFT_AMOUNT = Decimal("9999999999999.99")


def parse_idr_amount(raw: Any) -> Decimal:
    """Parse an LLM-proposed amount; raise ValueError when unreadable.

    Shared by the draft gate and the tool argument validators so every
    model path (shared, BYOK, Muse) reads nominal strings the same way.
    """
    if isinstance(raw, bool) or raw is None:
        raise ValueError("amount")
    if isinstance(raw, Decimal):
        amount = raw
    elif isinstance(raw, (int, float)):
        if isinstance(raw, float) and not math.isfinite(raw):
            raise ValueError("amount")
        amount = Decimal(str(raw))
    elif isinstance(raw, str):
        text = raw.strip()
        if text.lower().startswith("rp"):
            text = text[2:].strip()
        text = text.replace(" ", "")
        if _AMOUNT_THOUSANDS_RE.match(text):
            text = text.replace(".", "").replace(",", ".")
        elif _AMOUNT_COMMA_THOUSANDS_RE.match(text):
            text = text.replace(",", "")
        elif _AMOUNT_COMMA_RE.match(text):
            text = text.replace(",", ".")
        elif not _AMOUNT_DOT_RE.match(text):
            raise ValueError("amount")
        try:
            amount = Decimal(text)
        except InvalidOperation:
            raise ValueError("amount")
    else:
        raise ValueError("amount")
    if not amount.is_finite() or amount > MAX_DRAFT_AMOUNT:
        raise ValueError("amount")
    return amount


def _parse_amount(raw: Any) -> Decimal:
    try:
        amount = parse_idr_amount(raw)
    except ValueError:
        raise DraftValidationError(f"Nominal '{raw}' tidak dapat dibaca sebagai angka. Transaksi tidak dicatat.")
    if amount <= 0:
        raise DraftValidationError("Nominal harus lebih besar dari 0. Transaksi tidak dicatat.")
    return amount


def create_draft(
    db: Session,
    user_id: UUID,
    action: str,
    amount: Any,
    account_name: Optional[str] = None,
    category_name: Optional[str] = None,
    description: Optional[str] = None,
    to_account_name: Optional[str] = None,
    source_channel: str = "WEB_AI",
    raw_input_text: Optional[str] = None,
    create_missing_category: bool = False,
    create_missing_account: bool = False,
) -> TransactionDraft:
    """Validate an AI proposal semantically and store it as a PENDING draft.

    Raises DraftValidationError with a clear reason; nothing is written
    to the ledger. With ``create_missing_category`` /
    ``create_missing_account`` (receipt/voice extraction, which has
    no tool loop) a named-but-missing category and funding account
    are created deterministically (account at zero balance, similar
    names rejected); the chat tool path leaves both off and uses the
    explicit create_category / create_account tools.
    """
    normalized = (action or "").strip().lower()
    if normalized not in VALID_ACTIONS:
        raise DraftValidationError(f"Aksi '{action}' tidak didukung. Transaksi tidak dicatat.")
    parsed_amount = _parse_amount(amount)
    account = _resolve_account(
        db, user_id, account_name, "Akun sumber",
        create_missing=create_missing_account,
    )

    category: Optional[Category] = None
    to_account: Optional[Account] = None
    if normalized == "expense":
        category = _resolve_category(
            db, user_id, category_name, CategoryType.EXPENSE,
            create_missing=create_missing_category,
        )
    elif normalized == "income":
        category = _resolve_category(
            db, user_id, category_name, CategoryType.INCOME,
            create_missing=create_missing_category,
        )
    else:
        to_account = _resolve_account(
            db, user_id, to_account_name, "Akun tujuan transfer",
            create_missing=create_missing_account,
        )
        if to_account.id == account.id:
            raise DraftValidationError("Akun sumber dan tujuan transfer tidak boleh sama.")

    warnings: List[str] = []
    if parsed_amount >= LARGE_AMOUNT_THRESHOLD:
        warnings.append(
            f"Nominal besar: Rp {parsed_amount:,.0f}. Periksa kembali sebelum mengonfirmasi."
        )
    if normalized in ("expense", "transfer") and parsed_amount > account.current_balance:
        warnings.append(
            f"Nominal melebihi saldo {account.name} saat ini "
            f"(Rp {account.current_balance:,.0f}). Periksa kembali sebelum mengonfirmasi."
        )

    draft = TransactionDraft(
        user_id=user_id,
        action=normalized,
        amount=parsed_amount,
        account_id=account.id,
        to_account_id=to_account.id if to_account else None,
        category_id=category.id if category else None,
        description=(description or "Transaksi").strip() or "Transaksi",
        source_channel=source_channel,
        raw_input_text=raw_input_text,
        warnings_json=json.dumps(warnings) if warnings else None,
        status=DraftStatus.PENDING,
    )
    db.add(draft)
    db.commit()
    db.refresh(draft)
    return draft


def serialize_draft(db: Session, draft: TransactionDraft) -> Dict[str, Any]:
    account = db.query(Account).filter(Account.id == draft.account_id).first()
    to_account = (
        db.query(Account).filter(Account.id == draft.to_account_id).first()
        if draft.to_account_id
        else None
    )
    category = (
        db.query(Category).filter(Category.id == draft.category_id).first()
        if draft.category_id
        else None
    )
    try:
        warnings = json.loads(draft.warnings_json) if draft.warnings_json else []
    except (json.JSONDecodeError, TypeError):
        warnings = []
    return {
        "id": str(draft.id),
        "action": draft.action,
        "type": draft.action.upper(),
        "amount": draft.amount,
        "account_name": account.name if account else None,
        "to_account_name": to_account.name if to_account else None,
        "category_name": category.name if category else ("Transfer" if draft.action == "transfer" else None),
        "description": draft.description,
        "status": draft.status.value if isinstance(draft.status, DraftStatus) else str(draft.status),
        "warnings": warnings,
        "transaction_id": str(draft.transaction_id) if draft.transaction_id else None,
        "created_at": draft.created_at.isoformat() if draft.created_at else None,
    }


def get_draft(db: Session, user_id: UUID, draft_id: UUID) -> Optional[TransactionDraft]:
    return (
        db.query(TransactionDraft)
        .filter(TransactionDraft.id == draft_id, TransactionDraft.user_id == user_id)
        .first()
    )


def list_pending_drafts(db: Session, user_id: UUID) -> List[TransactionDraft]:
    return (
        db.query(TransactionDraft)
        .filter(
            TransactionDraft.user_id == user_id,
            TransactionDraft.status == DraftStatus.PENDING,
        )
        .order_by(TransactionDraft.created_at.desc())
        .all()
    )


def confirm_draft(
    db: Session, user_id: UUID, draft_id: UUID
) -> Tuple[TransactionDraft, Transaction, Optional[Decimal]]:
    """Convert a PENDING draft into exactly one ledger transaction.

    Idempotent: confirming an already-confirmed draft returns the original
    transaction and writes nothing new. Confirming a cancelled draft fails.
    """
    draft = (
        db.query(TransactionDraft)
        .filter(TransactionDraft.id == draft_id, TransactionDraft.user_id == user_id)
        .with_for_update()
        .populate_existing()
        .first()
    )
    if draft is None:
        raise DraftValidationError("Draf transaksi tidak ditemukan.")
    status = draft.status.value if isinstance(draft.status, DraftStatus) else str(draft.status)
    if status == DraftStatus.CONFIRMED.value and draft.transaction_id:
        tx = db.query(Transaction).filter(Transaction.id == draft.transaction_id).first()
        account = db.query(Account).filter(Account.id == draft.account_id).first()
        if tx is not None:
            return draft, tx, Decimal(str(account.current_balance)) if account else None
    if status == DraftStatus.CANCELLED.value:
        raise DraftValidationError("Draf transaksi sudah dibatalkan dan tidak dapat dikonfirmasi.")

    ledger = LedgerService(db, auto_commit=False)
    matched_vault = None
    if draft.action == "expense":
        recon_service = VaultReconciliationService(db)
        matched_vault = recon_service.find_matching_fixed_bill_vault(
            user_id=user_id,
            description=draft.description,
            amount=draft.amount,
        )
        tx = ledger.record_expense(
            user_id=user_id,
            account_id=draft.account_id,
            category_id=draft.category_id,
            amount=draft.amount,
            description=draft.description,
            source_channel=draft.source_channel,
            raw_input_text=draft.raw_input_text,
            vault_id=matched_vault.id if matched_vault else None,
        )
        if matched_vault:
            recon_service.reconcile_fixed_bill_vault(
                user_id=user_id,
                vault=matched_vault,
                transaction=tx,
                amount=draft.amount,
            )
    elif draft.action == "income":
        tx = ledger.record_income(
            user_id=user_id,
            account_id=draft.account_id,
            category_id=draft.category_id,
            amount=draft.amount,
            description=draft.description,
            source_channel=draft.source_channel,
        )
    else:
        if not draft.to_account_id:
            raise DraftValidationError("Draf transfer tidak memiliki akun tujuan.")
        tx = ledger.record_transfer(
            user_id=user_id,
            from_account_id=draft.account_id,
            to_account_id=draft.to_account_id,
            amount=draft.amount,
            description=draft.description,
        )

    draft.status = DraftStatus.CONFIRMED
    draft.transaction_id = tx.id
    draft.resolved_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(draft)
    db.refresh(tx)
    account = db.query(Account).filter(Account.id == draft.account_id).first()
    return draft, tx, Decimal(str(account.current_balance)) if account else None


def cancel_draft(db: Session, user_id: UUID, draft_id: UUID) -> TransactionDraft:
    """Cancel a PENDING draft; writes nothing to the ledger. Idempotent."""
    draft = (
        db.query(TransactionDraft)
        .filter(TransactionDraft.id == draft_id, TransactionDraft.user_id == user_id)
        .with_for_update()
        .populate_existing()
        .first()
    )
    if draft is None:
        raise DraftValidationError("Draf transaksi tidak ditemukan.")
    status = draft.status.value if isinstance(draft.status, DraftStatus) else str(draft.status)
    if status == DraftStatus.CONFIRMED.value:
        raise DraftValidationError(
            "Draf sudah dikonfirmasi menjadi transaksi dan tidak dapat dibatalkan dari sini."
        )
    if status == DraftStatus.PENDING.value:
        draft.status = DraftStatus.CANCELLED
        draft.resolved_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(draft)
    return draft
