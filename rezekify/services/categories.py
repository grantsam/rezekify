"""Deterministic category creation for the agent paths.

The model may only propose a category name and type; this service
validates them and writes at most one Category row scoped to the
request's user_id. Creation is idempotent: an existing category with
the same name (case-insensitive) and type is returned unchanged, so
the copilot can call create_category before record_transaction
without duplicating rows or touching another user's categories.
Accounts live in services/accounts.py.
"""

import re
from typing import Any, Optional, Tuple
from uuid import UUID

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from rezekify.db.models import Category, CategoryType

MAX_CATEGORY_NAME_CHARS = 50  # categories.name is String(50)
# Letters/digits (unicode), spaces and the punctuation real category
# names use ("Makanan & Minuman", "Transportasi/Online"). SQL
# wildcards (% _) and control characters are rejected so the name can
# never widen a later ilike match.
_CATEGORY_NAME_RE = re.compile(r"^(?:[^\W_]|[ &\-/.'()])+$", re.UNICODE)


class CategoryValidationError(ValueError):
    """Invalid category proposal; message is user-facing."""


def validate_category_name(name: Any) -> str:
    """Return the cleaned category name or raise CategoryValidationError."""
    if not isinstance(name, str):
        raise CategoryValidationError("Nama kategori wajib berupa teks.")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        raise CategoryValidationError("Nama kategori mengandung karakter tidak valid.")
    cleaned = " ".join(name.split())
    if not cleaned:
        raise CategoryValidationError("Nama kategori wajib disebutkan.")
    if len(cleaned) > MAX_CATEGORY_NAME_CHARS:
        raise CategoryValidationError(
            f"Nama kategori maksimal {MAX_CATEGORY_NAME_CHARS} karakter."
        )
    if not _CATEGORY_NAME_RE.match(cleaned) or not any(
        ch.isalnum() for ch in cleaned
    ):
        raise CategoryValidationError(
            "Nama kategori hanya boleh berisi huruf, angka, spasi, dan tanda &-/.'()"
        )
    return cleaned


def normalize_category_type(value: Any) -> CategoryType:
    """Accept EXPENSE/INCOME (any case); reject everything else."""
    if isinstance(value, CategoryType):
        return value
    if isinstance(value, str):
        normalized = value.strip().upper()
        if normalized in (CategoryType.EXPENSE.value, CategoryType.INCOME.value):
            return CategoryType(normalized)
    raise CategoryValidationError(
        "Tipe kategori harus EXPENSE (pengeluaran) atau INCOME (pemasukan)."
    )


def find_category(
    db: Session, user_id: UUID, name: str, category_type: CategoryType
) -> Optional[Category]:
    """Exact case-insensitive match within the user's own categories."""
    return (
        db.query(Category)
        .filter(
            Category.user_id == user_id,
            Category.category_type == category_type,
            Category.name.ilike(name),
        )
        .order_by(Category.name.asc(), Category.id.asc())
        .first()
    )


def create_category_idempotent(
    db: Session, user_id: UUID, name: Any, category_type: Any
) -> Tuple[Category, bool]:
    """Create the user's category or return the existing one.

    Returns (category, created). Raises CategoryValidationError for an
    invalid name/type; nothing is written in that case.
    """
    cleaned = validate_category_name(name)
    cat_type = normalize_category_type(category_type)
    existing = find_category(db, user_id, cleaned, cat_type)
    if existing is not None:
        return existing, False
    category = Category(user_id=user_id, name=cleaned, category_type=cat_type)
    db.add(category)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = find_category(db, user_id, cleaned, cat_type)
        if existing is not None:
            return existing, False
        raise
    db.refresh(category)
    return category, True
