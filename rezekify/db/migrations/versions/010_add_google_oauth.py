"""add google_sub and make users.password_hash nullable

Revision ID: 010
Revises: 009
Create Date: 2026-12-09
"""
from alembic import op
import sqlalchemy as sa

revision = "010"
down_revision = "009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.alter_column("password_hash", existing_type=sa.String(length=255), nullable=True)
        batch_op.add_column(sa.Column("google_sub", sa.String(length=255), nullable=True))
        batch_op.create_index("ix_users_google_sub", ["google_sub"], unique=True)


def downgrade() -> None:
    op.execute(sa.text("UPDATE users SET password_hash = '!google-oauth-only' WHERE password_hash IS NULL"))
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_index("ix_users_google_sub")
        batch_op.drop_column("google_sub")
        batch_op.alter_column("password_hash", existing_type=sa.String(length=255), nullable=False)
