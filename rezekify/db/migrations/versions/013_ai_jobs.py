"""add ai_jobs + bridge_state + bridge_nonces for Muse long-poll bridge

Revision ID: 013
Revises: 012
Create Date: 2026-12-13
"""
from alembic import op
import sqlalchemy as sa

from rezekify.db.models import GUID

revision = "013"
down_revision = "012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ai_jobs",
        sa.Column("id", GUID(), nullable=False),
        sa.Column("user_id", GUID(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="queued"),
        sa.Column("kind", sa.String(length=20), nullable=False),
        sa.Column("payload_json", sa.Text(), nullable=True),
        sa.Column("result_json", sa.Text(), nullable=True),
        sa.Column("draft_id", GUID(), nullable=True),
        sa.Column("idempotency_key", sa.String(length=64), nullable=False),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deadline_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["draft_id"], ["transaction_drafts.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("idempotency_key"),
    )
    op.create_index("idx_ai_jobs_status_created", "ai_jobs", ["status", "created_at"])
    op.create_index("idx_ai_jobs_user_status", "ai_jobs", ["user_id", "status"])
    op.create_index(op.f("ix_ai_jobs_user_id"), "ai_jobs", ["user_id"])
    # One active (queued/claimed) job per user, enforced across workers.
    op.create_index(
        "uq_ai_jobs_one_active_per_user",
        "ai_jobs",
        ["user_id"],
        unique=True,
        sqlite_where=sa.text("status IN ('queued', 'claimed')"),
        postgresql_where=sa.text("status IN ('queued', 'claimed')"),
    )

    op.create_table(
        "bridge_state",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("listener_generation", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("lock_counter", sa.Integer(), nullable=False, server_default="0"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.execute(
        "INSERT INTO bridge_state (id, listener_generation, lock_counter) "
        "VALUES (1, 0, 0)"
    )

    op.create_table(
        "bridge_nonces",
        sa.Column("nonce", sa.String(length=128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("nonce"),
    )
    op.create_index("idx_bridge_nonces_expires", "bridge_nonces", ["expires_at"])


def downgrade() -> None:
    op.drop_index("idx_bridge_nonces_expires", table_name="bridge_nonces")
    op.drop_table("bridge_nonces")
    op.drop_table("bridge_state")
    op.drop_index("uq_ai_jobs_one_active_per_user", table_name="ai_jobs")
    op.drop_index(op.f("ix_ai_jobs_user_id"), table_name="ai_jobs")
    op.drop_index("idx_ai_jobs_user_status", table_name="ai_jobs")
    op.drop_index("idx_ai_jobs_status_created", table_name="ai_jobs")
    op.drop_table("ai_jobs")
