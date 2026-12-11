"""add transaction_drafts for AI confirmation drafts

Revision ID: 012
Revises: 011
Create Date: 2026-12-12
"""
from alembic import op
import sqlalchemy as sa

from rezekify.db.models import GUID

revision = "012"
down_revision = "011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "transaction_drafts",
        sa.Column("id", GUID(), nullable=False),
        sa.Column("user_id", GUID(), nullable=False),
        sa.Column("action", sa.String(length=20), nullable=False),
        sa.Column("amount", sa.Numeric(15, 2), nullable=False),
        sa.Column("account_id", GUID(), nullable=False),
        sa.Column("to_account_id", GUID(), nullable=True),
        sa.Column("category_id", GUID(), nullable=True),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("source_channel", sa.String(length=20), nullable=False, server_default="WEB_AI"),
        sa.Column("raw_input_text", sa.Text(), nullable=True),
        sa.Column("warnings_json", sa.Text(), nullable=True),
        sa.Column(
            "status",
            sa.Enum("PENDING", "CONFIRMED", "CANCELLED", name="draftstatus", native_enum=False),
            nullable=False,
            server_default="PENDING",
        ),
        sa.Column("transaction_id", GUID(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True, server_default=sa.func.now()),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["account_id"], ["accounts.id"]),
        sa.ForeignKeyConstraint(["category_id"], ["categories.id"]),
        sa.ForeignKeyConstraint(["to_account_id"], ["accounts.id"]),
        sa.ForeignKeyConstraint(["transaction_id"], ["transactions.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("transaction_id", name="uq_transaction_drafts_transaction"),
    )
    op.create_index("idx_transaction_drafts_user_status", "transaction_drafts", ["user_id", "status"])
    op.create_index(op.f("ix_transaction_drafts_user_id"), "transaction_drafts", ["user_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_transaction_drafts_user_id"), table_name="transaction_drafts")
    op.drop_index("idx_transaction_drafts_user_status", table_name="transaction_drafts")
    op.drop_table("transaction_drafts")
