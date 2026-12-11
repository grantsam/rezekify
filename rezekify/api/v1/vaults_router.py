"""Vaults (Sinking Funds & Fixed Commitments) Router."""

from datetime import date, datetime
from decimal import Decimal
from typing import List, Optional, cast
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from rezekify.api.deps import get_current_user, get_db
from rezekify.api.v1.transactions_router import TransactionItemResponse
from rezekify.db.models import (
    Account,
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
from rezekify.services.runway import RunwayService
from rezekify.services.vault_reconciliation import advance_one_month

vaults_router = APIRouter()


class VaultCreateRequest(BaseModel):
    name: str
    vault_type: VaultType = VaultType.SAVINGS
    target_amount: Decimal
    allocated_amount: Decimal = Decimal("0.00")
    target_date: Optional[date] = None
    is_locked: bool = False


class VaultUpdateRequest(BaseModel):
    name: str
    target_amount: Decimal
    allocated_amount: Decimal
    target_date: Optional[date] = None


class VaultDepositRequest(BaseModel):
    amount: Decimal = Field(gt=0)
    source_account_id: Optional[UUID] = None


class VaultPayBillRequest(BaseModel):
    account_id: UUID
    category_id: Optional[UUID] = None
    amount: Optional[Decimal] = None
    notes: Optional[str] = None


class VaultResponse(BaseModel):
    id: UUID
    name: str
    vault_type: VaultType
    target_amount: Decimal
    allocated_amount: Decimal
    target_date: Optional[date]
    is_locked: bool
    last_paid_at: Optional[datetime] = None
    last_paid_amount: Optional[Decimal] = None

    model_config = ConfigDict(from_attributes=True)


class VaultPayBillResponse(BaseModel):
    vault: VaultResponse
    transaction: TransactionItemResponse

    model_config = ConfigDict(from_attributes=True)


class VaultAllocationItem(BaseModel):
    vault_id: UUID
    amount: Decimal = Field(gt=0)


class VaultDistributeRequest(BaseModel):
    total_amount: Decimal = Field(gt=0)
    source_account_id: Optional[UUID] = None
    allocations: List[VaultAllocationItem] = Field(min_length=1)


class VaultDistributeResponse(BaseModel):
    total_allocated: Decimal
    source_account_id: Optional[UUID] = None
    vaults: List[VaultResponse]

    model_config = ConfigDict(from_attributes=True)


def _payment_filters(user_id: UUID, vault_ids: list) -> tuple:
    """Pembayaran = entri DEBIT ber-vault_id milik tenant ini saja."""
    return (
        LedgerEntry.user_id == user_id,
        Transaction.user_id == user_id,
        LedgerEntry.vault_id.in_(vault_ids),
        LedgerEntry.entry_type == EntryType.DEBIT,
    )


def _latest_payment_rows(db: Session, filters: tuple) -> list:
    """Satu query agregat MAX(transaction_date) per pos + join balik nominal.

    Transaksi terhapus tidak muncul: delete bersifat hard delete.
    """
    latest = (
        select(
            LedgerEntry.vault_id.label("vault_id"),
            func.max(Transaction.transaction_date).label("last_paid_at"),
        )
        .join(Transaction, Transaction.id == LedgerEntry.transaction_id)
        .where(*filters)
        .group_by(LedgerEntry.vault_id)
        .subquery()
    )
    return list(
        db.execute(
            select(
                LedgerEntry.vault_id, Transaction.transaction_date,
                Transaction.created_at, Transaction.id, LedgerEntry.amount,
            )
            .join(Transaction, Transaction.id == LedgerEntry.transaction_id)
            .join(
                latest,
                and_(
                    latest.c.vault_id == LedgerEntry.vault_id,
                    latest.c.last_paid_at == Transaction.transaction_date,
                ),
            )
            .where(*filters)
        ).all()
    )


def _last_payments(db: Session, user_id: UUID, vault_ids: list) -> dict:
    """Pembayaran terakhir per pos dalam satu query, bukan N+1."""
    if not vault_ids:
        return {}
    rows = _latest_payment_rows(db, _payment_filters(user_id, vault_ids))
    best: dict = {}
    for vault_id, paid_at, created_at, tx_id, amount in rows:
        # Tie tanggal sama: transaksi yang dibuat terakhir yang menang.
        key = (paid_at, created_at or paid_at, str(tx_id))
        if vault_id not in best or key > best[vault_id][0]:
            best[vault_id] = (key, (paid_at, amount))
    return {vault_id: value for vault_id, (_, value) in best.items()}


def _vault_response(vault: Vault, last_paid=None) -> VaultResponse:
    paid_at, amount = last_paid or (None, None)
    return VaultResponse(
        id=vault.id,
        name=vault.name,
        vault_type=vault.vault_type,
        target_amount=vault.target_amount,
        allocated_amount=vault.allocated_amount,
        target_date=vault.target_date,
        is_locked=vault.is_locked,
        last_paid_at=paid_at,
        last_paid_amount=amount,
    )


def _vault_responses(db: Session, user_id: UUID, vaults: list) -> list:
    payments = _last_payments(db, user_id, [vault.id for vault in vaults])
    return [_vault_response(vault, payments.get(vault.id)) for vault in vaults]


def _single_vault_response(db: Session, user_id: UUID, vault: Vault) -> VaultResponse:
    return _vault_responses(db, user_id, [vault])[0]


@vaults_router.get("", response_model=List[VaultResponse])
@vaults_router.get("/", response_model=List[VaultResponse])
def list_vaults(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lists all commitment vaults and sinking funds for the user."""
    vaults = db.query(Vault).filter(Vault.user_id == current_user.id).all()
    return _vault_responses(db, current_user.id, vaults)


@vaults_router.post("/distribute", response_model=VaultDistributeResponse)
def distribute_vaults(
    req: VaultDistributeRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Distributes a lump-sum amount across multiple vaults atomically."""
    total_alloc = sum((item.amount for item in req.allocations), Decimal("0.00"))
    if total_alloc != req.total_amount:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Total alokasi ({total_alloc}) tidak sama dengan total dana yang didistribusikan ({req.total_amount}).",
        )

    if req.source_account_id:
        source_acc = (
            db.query(Account)
            .filter_by(id=req.source_account_id, user_id=current_user.id)
            .one_or_none()
        )
        if not source_acc:
            raise HTTPException(status_code=404, detail="Rekening sumber tidak ditemukan.")
        if source_acc.current_balance < req.total_amount:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Saldo rekening tidak mencukupi untuk dialokasikan ke pos dana.",
            )

    target_vault_ids = {item.vault_id for item in req.allocations}
    vaults = (
        db.query(Vault)
        .filter(Vault.user_id == current_user.id, Vault.id.in_(target_vault_ids))
        .all()
    )
    vault_map: dict[UUID, Vault] = {cast(UUID, vault.id): vault for vault in vaults}
    if len(vault_map) != len(target_vault_ids):
        raise HTTPException(status_code=404, detail="Satu atau lebih pos dana tidak ditemukan.")

    for item in req.allocations:
        vault = vault_map[item.vault_id]
        vault.allocated_amount += item.amount
        vault.is_locked = True

    db.commit()
    for vault in vaults:
        db.refresh(vault)

    RunwayService.clear_cache(user_id=current_user.id)

    ordered_vaults = [vault_map[vid] for vid in dict.fromkeys(item.vault_id for item in req.allocations)]

    return VaultDistributeResponse(
        total_allocated=total_alloc,
        source_account_id=req.source_account_id,
        vaults=_vault_responses(db, current_user.id, ordered_vaults),
    )


@vaults_router.get("/{vault_id}", response_model=VaultResponse)
def get_vault(
    vault_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retrieves a single vault by ID."""
    vault = db.query(Vault).filter_by(id=vault_id, user_id=current_user.id).one_or_none()
    if not vault:
        raise HTTPException(status_code=404, detail="Pos dana tidak ditemukan.")
    return _single_vault_response(db, current_user.id, vault)


@vaults_router.post("", response_model=VaultResponse)
@vaults_router.post("/", response_model=VaultResponse)
def create_vault(
    req: VaultCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Creates a new savings goal or fixed bill commitment vault."""
    vault = Vault(
        user_id=current_user.id,
        name=req.name.strip(),
        vault_type=req.vault_type,
        target_amount=req.target_amount,
        allocated_amount=req.allocated_amount,
        target_date=req.target_date,
        is_locked=req.is_locked,
    )
    db.add(vault)
    db.commit()
    db.refresh(vault)
    RunwayService.clear_cache(user_id=current_user.id)
    return _vault_response(vault)


@vaults_router.patch("/{vault_id}/toggle-lock", response_model=VaultResponse)
def toggle_vault_lock(
    vault_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    vault = db.query(Vault).filter_by(id=vault_id, user_id=current_user.id).one_or_none()
    if not vault:
        raise HTTPException(status_code=404, detail="Pos dana tidak ditemukan.")
    vault.is_locked = not vault.is_locked
    db.commit()
    db.refresh(vault)
    RunwayService.clear_cache(user_id=current_user.id)
    return _single_vault_response(db, current_user.id, vault)


@vaults_router.post("/{vault_id}/deposit", response_model=VaultResponse)
def deposit_to_vault(
    vault_id: UUID,
    req: VaultDepositRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Deposits funds into a vault, automatically securing it with a lock."""
    vault = db.query(Vault).filter_by(id=vault_id, user_id=current_user.id).one_or_none()
    if not vault:
        raise HTTPException(status_code=404, detail="Pos dana tidak ditemukan.")

    if req.source_account_id:
        source_acc = (
            db.query(Account)
            .filter_by(id=req.source_account_id, user_id=current_user.id)
            .one_or_none()
        )
        if not source_acc:
            raise HTTPException(status_code=404, detail="Rekening sumber tidak ditemukan.")
        if source_acc.current_balance < req.amount:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Saldo rekening tidak mencukupi untuk dialokasikan ke pos dana.",
            )

    vault.allocated_amount += req.amount
    vault.is_locked = True
    db.commit()
    db.refresh(vault)
    RunwayService.clear_cache(user_id=current_user.id)
    return _single_vault_response(db, current_user.id, vault)


@vaults_router.post("/{vault_id}/pay-bill", response_model=VaultPayBillResponse)
def pay_bill_vault(
    vault_id: UUID,
    req: VaultPayBillRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Pays a fixed bill, records a double-entry ledger expense, and rolls over cycle."""
    vault = db.query(Vault).filter_by(id=vault_id, user_id=current_user.id).one_or_none()
    if not vault:
        raise HTTPException(status_code=404, detail="Pos dana tidak ditemukan.")

    pay_amount = req.amount if req.amount is not None else (vault.target_amount or vault.allocated_amount)
    if not pay_amount or pay_amount <= 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nominal pembayaran harus lebih besar dari 0.",
        )

    account = (
        db.query(Account)
        .filter_by(id=req.account_id, user_id=current_user.id)
        .one_or_none()
    )
    if not account:
        raise HTTPException(status_code=404, detail="Rekening sumber pembayaran tidak ditemukan.")
    if account.current_balance < pay_amount:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Saldo rekening tidak mencukupi untuk membayar tagihan.",
        )

    category = None
    if req.category_id:
        category = (
            db.query(Category)
            .filter_by(id=req.category_id, user_id=current_user.id)
            .one_or_none()
        )
        if not category:
            raise HTTPException(status_code=404, detail="Kategori tidak ditemukan.")
    else:
        category = (
            db.query(Category)
            .filter(
                Category.user_id == current_user.id,
                Category.category_type == CategoryType.EXPENSE,
                Category.name.ilike("%Tagihan%"),
            )
            .first()
        )
        if not category:
            category = (
                db.query(Category)
                .filter(
                    Category.user_id == current_user.id,
                    Category.category_type == CategoryType.EXPENSE,
                )
                .first()
            )
        if not category:
            category = Category(
                user_id=current_user.id,
                name="Tagihan",
                category_type=CategoryType.EXPENSE,
            )
            db.add(category)
            db.flush()

    ledger_service = LedgerService(db, auto_commit=False)
    tx = ledger_service.record_expense(
        user_id=current_user.id,
        account_id=account.id,
        category_id=category.id,
        amount=pay_amount,
        description=req.notes or f"Pembayaran tagihan: {vault.name}",
        source_channel="WEB_UI",
        vault_id=vault.id,
    )

    vault.allocated_amount = Decimal("0.00")
    if vault.target_date:
        vault.target_date = advance_one_month(vault.target_date)

    db.commit()
    db.refresh(vault)
    db.refresh(tx)
    RunwayService.clear_cache(user_id=current_user.id)

    return VaultPayBillResponse(
        vault=_single_vault_response(db, current_user.id, vault), transaction=tx
    )


@vaults_router.put("/{vault_id}", response_model=VaultResponse)
def update_vault(
    vault_id: UUID,
    req: VaultUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    vault = db.query(Vault).filter_by(id=vault_id, user_id=current_user.id).one_or_none()
    if not vault:
        raise HTTPException(status_code=404, detail="Pos dana tidak ditemukan.")

    if vault.is_locked and req.allocated_amount < vault.allocated_amount:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Dana komitmen terkunci. Buka kunci terlebih dahulu untuk menarik atau mengurangi alokasi dana.",
        )

    vault.name = req.name.strip()
    vault.target_amount = req.target_amount
    vault.allocated_amount = req.allocated_amount
    vault.target_date = req.target_date
    db.commit()
    db.refresh(vault)
    RunwayService.clear_cache(user_id=current_user.id)
    return _single_vault_response(db, current_user.id, vault)


@vaults_router.delete("/{vault_id}")
def delete_vault(
    vault_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    vault = db.query(Vault).filter_by(id=vault_id, user_id=current_user.id).one_or_none()
    if not vault:
        raise HTTPException(status_code=404, detail="Pos dana tidak ditemukan.")

    if vault.is_locked:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Komitmen dana terkunci. Buka kunci terlebih dahulu untuk menghapus pos dana.",
        )

    db.query(LedgerEntry).filter(LedgerEntry.vault_id == vault.id).update({LedgerEntry.vault_id: None})
    db.delete(vault)
    db.commit()
    RunwayService.clear_cache(user_id=current_user.id)
    return {"detail": "Pos dana berhasil dihapus."}
