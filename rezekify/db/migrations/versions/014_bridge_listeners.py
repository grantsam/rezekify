"""add bridge_listeners for capped parallel Muse long-poll rooms

Revision ID: 014
Revises: 013
Create Date: 2026-12-13
"""
from alembic import op
import sqlalchemy as sa

revision = "014"
down_revision = "013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "bridge_listeners",
        sa.Column("room", sa.String(length=64), nullable=False),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("room"),
    )
    op.create_index("idx_bridge_listeners_expires", "bridge_listeners", ["expires_at"])


def downgrade() -> None:
    op.drop_index("idx_bridge_listeners_expires", table_name="bridge_listeners")
    op.drop_table("bridge_listeners")
