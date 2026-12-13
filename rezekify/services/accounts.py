"""Deterministic account creation for the agent paths.

The model may only propose an account name (and optionally a type);
this service validates it and writes at most one Account row scoped
to the request's user_id, always at zero balance. Creation is
idempotent on the exact case-insensitive name: an existing account
is returned unchanged (an inactive one is reactivated), so the
copilot can call create_account before record_transaction without
duplicating rows or touching another user's accounts.

Similar-but-not-equal names (``BCA`` vs ``BCA Syariah``) are never
silently merged or created: the caller gets the similar candidates
back so the agent asks the user which account they meant. Opening
balances are deliberately not accepted here -- the account starts
at zero and the user adjusts the real balance in the app, so no new
money path is invented beside the ledger.
"""

import re
from decimal import Decimal
from typing import Any, List, Optional, Tuple
from uuid import UUID

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from rezekify.db.models import Account, AccountType

MAX_ACCOUNT_NAME_CHARS = 100  # accounts.name is String(100)
# Same alphabet as category names: letters/digits (unicode), spaces
# and the punctuation real account names use. SQL wildcards (% _)
# and control characters are rejected so the name can never widen a
# later ilike match.
_ACCOUNT_NAME_RE = re.compile(r"^(?:[^\W_]|[ &\-/.'()])+$", re.UNICODE)

# Deterministic type inference when the model does not state one.
_EWALLET_NAMES = {
    "dana", "ovo", "gopay", "go-pay", "shopeepay", "shopee pay",
    "linkaja", "link aja", "jenius", "flip", "sakuku", "isaku",
    "doku", "paytren", "astrapay", "blu", "seabank", "jago",
}
_CASH_NAMES = {"tunai", "cash", "dompet", "uang tunai", "kas"}


class AccountValidationError(ValueError):
    """Invalid account proposal; message is user-facing."""


class SimilarAccountError(AccountValidationError):
    """Proposed name is similar to existing account(s); ask the user."""

    def __init__(self, proposed: str, candidates: List[str]):
        self.proposed = proposed
        self.candidates = candidates
        names = ", ".join(candidates)
        super().__init__(
            f"Akun '{proposed}' mirip dengan akun yang sudah ada: {names}. "
            "Tanyakan ke pengguna akun mana yang dimaksud; jangan membuat "
            "akun baru atau menggabungkannya diam-diam."
        )


def validate_account_name(name: Any) -> str:
    """Return the cleaned account name or raise AccountValidationError."""
    if not isinstance(name, str):
        raise AccountValidationError("Nama akun wajib berupa teks.")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        raise AccountValidationError("Nama akun mengandung karakter tidak valid.")
    cleaned = " ".join(name.split())
    if not cleaned:
        raise AccountValidationError("Nama akun wajib disebutkan.")
    if len(cleaned) > MAX_ACCOUNT_NAME_CHARS:
        raise AccountValidationError(
            f"Nama akun maksimal {MAX_ACCOUNT_NAME_CHARS} karakter."
        )
    if not _ACCOUNT_NAME_RE.match(cleaned) or not any(
        ch.isalnum() for ch in cleaned
    ):
        raise AccountValidationError(
            "Nama akun hanya boleh berisi huruf, angka, spasi, dan tanda &-/.'()"
        )
    return cleaned


def normalize_account_type(value: Any, name: str) -> AccountType:
    """Accept CASH/BANK/EWALLET; infer deterministically when omitted.

    LIABILITY is refused: a debt account changes ledger sign
    semantics, so it stays an explicit in-app decision.
    """
    if isinstance(value, AccountType):
        if value is AccountType.LIABILITY:
            raise AccountValidationError(
                "Akun utang (LIABILITY) tidak bisa dibuat lewat agen; "
                "buat lewat aplikasi."
            )
        return value
    if isinstance(value, str) and value.strip():
        normalized = value.strip().upper().replace("-", "").replace(" ", "")
        aliases = {
            "CASH": AccountType.CASH,
            "TUNAI": AccountType.CASH,
            "BANK": AccountType.BANK,
            "EWALLET": AccountType.EWALLET,
            "E-WALLET": AccountType.EWALLET,
        }
        if normalized in aliases:
            return aliases[normalized]
        raise AccountValidationError(
            "Tipe akun harus CASH, BANK, atau EWALLET. Akun utang "
            "(LIABILITY) dibuat lewat aplikasi."
        )
    lowered = name.strip().lower()
    if lowered in _CASH_NAMES:
        return AccountType.CASH
    if lowered in _EWALLET_NAMES:
        return AccountType.EWALLET
    return AccountType.BANK


def find_account(db: Session, user_id: UUID, name: str) -> Optional[Account]:
    """Exact case-insensitive match within the user's own accounts."""
    return (
        db.query(Account)
        .filter(Account.user_id == user_id, Account.name.ilike(name))
        .order_by(Account.name.asc(), Account.id.asc())
        .first()
    )


def similar_accounts(db: Session, user_id: UUID, name: str) -> List[Account]:
    """Active accounts whose name contains or is contained in ``name``."""
    lowered = name.strip().lower()
    rows = (
        db.query(Account)
        .filter(Account.user_id == user_id, Account.is_active.is_(True))
        .order_by(Account.name.asc())
        .all()
    )
    return [
        row
        for row in rows
        if row.name.strip().lower() != lowered
        and (lowered in row.name.strip().lower() or row.name.strip().lower() in lowered)
    ]


def create_account_idempotent(
    db: Session, user_id: UUID, name: Any, account_type: Any = None
) -> Tuple[Account, bool]:
    """Create the user's zero-balance account or return the existing one.

    Returns (account, created). Raises AccountValidationError for an
    invalid name/type and SimilarAccountError when a similar account
    already exists; nothing is written in either case.
    """
    cleaned = validate_account_name(name)
    acc_type = normalize_account_type(account_type, cleaned)
    existing = find_account(db, user_id, cleaned)
    if existing is not None:
        if not existing.is_active:
            existing.is_active = True
            db.commit()
            db.refresh(existing)
        return existing, False
    similar = similar_accounts(db, user_id, cleaned)
    if similar:
        raise SimilarAccountError(cleaned, [row.name for row in similar])
    account = Account(
        user_id=user_id,
        name=cleaned,
        account_type=acc_type,
        current_balance=Decimal("0.00"),
        is_active=True,
    )
    db.add(account)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = find_account(db, user_id, cleaned)
        if existing is not None:
            return existing, False
        raise
    db.refresh(account)
    return account, True
