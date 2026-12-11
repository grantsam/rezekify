"""Accounts Management Router."""

from decimal import Decimal
from typing import List, Optional
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, field_validator
from sqlalchemy.orm import Session

from rezekify.api.deps import get_current_user, get_db
from rezekify.db.models import Account, AccountType, Category, CategoryType, LedgerEntry, User
from rezekify.services.ledger import LedgerService
from rezekify.services.runway import RunwayService

accounts_router = APIRouter()


class AccountCreateRequest(BaseModel):
    name: str
    account_type: AccountType
    initial_balance: Decimal = Decimal("0.00")
    current_balance: Optional[Decimal] = None


class AccountUpdateRequest(BaseModel):
    name: Optional[str] = None
    account_type: Optional[AccountType] = None


class AdjustBalanceRequest(BaseModel):
    actual_balance: Decimal
    notes: Optional[str] = None

    @field_validator("actual_balance")
    @classmethod
    def validate_actual_balance(cls, value: Decimal) -> Decimal:
        # Negatif diizinkan (overdraft/kelebihan bayar); sub-sen ditolak
        # agar input user tidak diam-diam diubah oleh pembulatan.
        if not value.is_finite() or abs(value) >= Decimal("10000000000000"):
            raise ValueError(
                "Saldo sebenarnya terlalu besar. Masukkan nominal di bawah Rp 10.000.000.000.000."
            )
        if value != value.quantize(Decimal("0.01")):
            raise ValueError(
                "Saldo sebenarnya maksimal 2 angka desimal. Periksa kembali nominal yang dimasukkan."
            )
        return value.quantize(Decimal("0.01"))


class AccountResponse(BaseModel):
    id: UUID
    name: str
    account_type: AccountType
    current_balance: Decimal
    is_active: bool

    model_config = ConfigDict(from_attributes=True)


@accounts_router.get("", response_model=List[AccountResponse])
@accounts_router.get("/", response_model=List[AccountResponse])
def list_accounts(
    include_inactive: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lists holding accounts for the authenticated user."""
    query = db.query(Account).filter(Account.user_id == current_user.id)
    if not include_inactive:
        query = query.filter(Account.is_active == True)
    return query.all()


@accounts_router.post("", response_model=AccountResponse)
@accounts_router.post("/", response_model=AccountResponse)
def create_account(
    req: AccountCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Creates a new cash/bank/ewallet account bucket."""
    balance = req.current_balance if req.current_balance is not None else req.initial_balance
    acc = Account(
        user_id=current_user.id,
        name=req.name.strip(),
        account_type=req.account_type,
        current_balance=balance,
    )
    db.add(acc)
    db.commit()
    db.refresh(acc)
    return acc


@accounts_router.put("/{account_id}", response_model=AccountResponse)
def update_account(
    account_id: UUID,
    req: AccountUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    account = (
        db.query(Account)
        .filter_by(id=account_id, user_id=current_user.id)
        .with_for_update()
        .populate_existing()
        .one_or_none()
    )
    if not account:
        raise HTTPException(status_code=404, detail="Rekening tidak ditemukan.")

    if req.account_type is not None and (
        (account.account_type == AccountType.LIABILITY) != (req.account_type == AccountType.LIABILITY)
    ):
        has_history = (
            db.query(LedgerEntry.id)
            .filter_by(account_id=account_id, user_id=current_user.id)
            .first()
        )
        if has_history:
            raise HTTPException(status_code=400, detail="Jenis aset/utang tidak dapat diubah setelah ada transaksi.")

    if req.name is not None and req.name.strip():
        account.name = req.name.strip()
    if req.account_type is not None:
        account.account_type = req.account_type

    db.commit()
    db.refresh(account)
    return account


def _get_adjustable_account(db: Session, user_id: UUID, account_id: UUID) -> Account:
    """Rekening milik user, terkunci; 404 bila bukan miliknya, 400 bila nonaktif."""
    account = (
        db.query(Account)
        .filter_by(id=account_id, user_id=user_id)
        .with_for_update()
        .populate_existing()
        .one_or_none()
    )
    if not account:
        raise HTTPException(status_code=404, detail="Rekening tidak ditemukan.")
    if not account.is_active:
        raise HTTPException(status_code=400, detail="Rekening nonaktif tidak dapat disesuaikan saldonya.")
    return account


def _get_or_create_adjustment_category(
    db: Session, user_id: UUID, category_type: CategoryType
) -> Category:
    """Kategori "Penyesuaian Saldo" per tipe, dibuat otomatis bila belum ada."""
    category = (
        db.query(Category)
        .filter_by(user_id=user_id, name="Penyesuaian Saldo", category_type=category_type)
        .first()
    )
    if not category:
        category = Category(user_id=user_id, name="Penyesuaian Saldo", category_type=category_type)
        db.add(category)
        db.flush()
    return category


@accounts_router.post("/{account_id}/adjust-balance", response_model=AccountResponse)
def adjust_balance(
    account_id: UUID,
    req: AdjustBalanceRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Sesuaikan saldo ke saldo sebenarnya lewat transaksi koreksi ledger."""
    account = _get_adjustable_account(db, current_user.id, account_id)
    difference = req.actual_balance - account.current_balance
    if difference == 0:
        raise HTTPException(status_code=400, detail="Saldo sudah sesuai, tidak ada penyesuaian.")
    # Ledger: income menaikkan aset tapi menurunkan LIABILITY, expense sebaliknya.
    is_income = (difference > 0) != (account.account_type == AccountType.LIABILITY)
    category_type = CategoryType.INCOME if is_income else CategoryType.EXPENSE
    category = _get_or_create_adjustment_category(db, current_user.id, category_type)
    description = "Penyesuaian Saldo"
    if req.notes and req.notes.strip():
        description = f"Penyesuaian Saldo: {req.notes.strip()}"
    ledger = LedgerService(db, auto_commit=False)
    record = ledger.record_income if is_income else ledger.record_expense
    record(
        user_id=current_user.id, account_id=account.id, category_id=category.id,
        amount=abs(difference), description=description, source_channel="WEB_UI",
    )
    db.commit()
    db.refresh(account)
    RunwayService.clear_cache(user_id=current_user.id)
    return account


@accounts_router.delete("/{account_id}")
def deactivate_account(
    account_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    account = db.query(Account).filter_by(id=account_id, user_id=current_user.id).one_or_none()
    if not account:
        raise HTTPException(status_code=404, detail="Rekening tidak ditemukan.")

    account.is_active = False
    db.commit()
    RunwayService.clear_cache(user_id=current_user.id)
    return {"detail": "Rekening berhasil dinonaktifkan."}
