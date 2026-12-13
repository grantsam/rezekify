"""add bridge room affinity: ai_jobs chain/affinity columns + room bindings

Revision ID: 015
Revises: 014
Create Date: 2026-12-13
"""
from alembic import op
import sqlalchemy as sa

revision = "015"
down_revision = "014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ai_jobs", sa.Column("chain_id", sa.String(length=64), nullable=True))
    op.add_column("ai_jobs", sa.Column("affinity_room", sa.String(length=64), nullable=True))
    op.add_column(
        "ai_jobs", sa.Column("affinity_expires_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column("ai_jobs", sa.Column("claimed_by_room", sa.String(length=64), nullable=True))
    op.create_index("idx_ai_jobs_chain", "ai_jobs", ["chain_id"])
    op.create_index("idx_ai_jobs_affinity_room", "ai_jobs", ["affinity_room", "status"])
    op.create_table(
        "bridge_room_bindings",
        sa.Column("room", sa.String(length=64), nullable=False),
        sa.Column("chain_id", sa.String(length=64), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.PrimaryKeyConstraint("room"),
    )
    op.create_index(
        "idx_bridge_room_bindings_expires", "bridge_room_bindings", ["expires_at"]
    )


def downgrade() -> None:
    op.drop_index("idx_bridge_room_bindings_expires", table_name="bridge_room_bindings")
    op.drop_table("bridge_room_bindings")
    op.drop_index("idx_ai_jobs_affinity_room", table_name="ai_jobs")
    op.drop_index("idx_ai_jobs_chain", table_name="ai_jobs")
    op.drop_column("ai_jobs", "claimed_by_room")
    op.drop_column("ai_jobs", "affinity_expires_at")
    op.drop_column("ai_jobs", "affinity_room")
    op.drop_column("ai_jobs", "chain_id")
