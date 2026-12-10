"""add admin flags, shared ai multi-provider tables, quota tracking, and audit logs

Revision ID: 011
Revises: 010
Create Date: 2026-12-10
"""
from alembic import op
import sqlalchemy as sa

from rezekify.db.models import GUID

revision = "011"
down_revision = "010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "platform_ai_configs",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("is_shared_ai_paused", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("user_daily_shared_quota", sa.Integer(), nullable=False, server_default="30"),
        sa.Column("global_daily_shared_cap", sa.Integer(), nullable=False, server_default="2000"),
        sa.Column("burst_chat_per_minute", sa.Integer(), nullable=False, server_default="10"),
        sa.Column("burst_media_per_minute", sa.Integer(), nullable=False, server_default="3"),
        sa.Column("burst_byok_per_minute", sa.Integer(), nullable=False, server_default="20"),
        sa.Column("guardrail_mode", sa.String(length=32), nullable=False, server_default="STRICT_FINANCE"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("id"),
    )

    op.create_table(
        "shared_ai_providers",
        sa.Column("id", GUID(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column(
            "protocol",
            sa.Enum("OPENAI", "ANTHROPIC", "GEMINI", name="sharedaiprotocol", native_enum=False),
            nullable=False,
        ),
        sa.Column("base_url", sa.String(length=512), nullable=True),
        sa.Column("priority", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("is_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_shared_ai_providers_priority", "shared_ai_providers", ["priority"], unique=False)

    op.create_table(
        "shared_ai_keys",
        sa.Column("id", GUID(), nullable=False),
        sa.Column("provider_id", GUID(), nullable=False),
        sa.Column("label", sa.String(length=100), nullable=False, server_default="API Key"),
        sa.Column("encrypted_key", sa.Text(), nullable=False),
        sa.Column("key_hint", sa.String(length=16), nullable=False, server_default=""),
        sa.Column("is_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("cooldown_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("failure_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_error", sa.String(length=120), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["provider_id"], ["shared_ai_providers.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_shared_ai_keys_provider_id", "shared_ai_keys", ["provider_id"], unique=False)

    op.create_table(
        "shared_ai_models",
        sa.Column("id", GUID(), nullable=False),
        sa.Column("provider_id", GUID(), nullable=False),
        sa.Column("model_name", sa.String(length=120), nullable=False),
        sa.Column("display_name", sa.String(length=120), nullable=False),
        sa.Column("supports_text", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("supports_vision", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("supports_audio", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("priority", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("is_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("is_user_selectable", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["provider_id"], ["shared_ai_providers.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_shared_ai_models_provider_id", "shared_ai_models", ["provider_id"], unique=False)
    op.create_index("ix_shared_ai_models_priority", "shared_ai_models", ["priority"], unique=False)

    op.create_table(
        "user_daily_ai_usages",
        sa.Column("id", GUID(), nullable=False),
        sa.Column("user_id", GUID(), nullable=False),
        sa.Column("usage_date", sa.Date(), nullable=False),
        sa.Column("request_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("bonus_quota", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("guardrail_blocked_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("rate_limited_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "usage_date", name="uq_user_daily_ai_usage"),
    )
    op.create_index("ix_user_daily_ai_usages_user_id", "user_daily_ai_usages", ["user_id"], unique=False)
    op.create_index("ix_user_daily_ai_usages_usage_date", "user_daily_ai_usages", ["usage_date"], unique=False)

    op.create_table(
        "platform_daily_ai_usages",
        sa.Column("usage_date", sa.Date(), nullable=False),
        sa.Column("request_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("guardrail_blocked_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("rate_limited_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("usage_date"),
    )

    op.create_table(
        "admin_audit_logs",
        sa.Column("id", GUID(), nullable=False),
        sa.Column("admin_user_id", GUID(), nullable=True),
        sa.Column("action", sa.String(length=80), nullable=False),
        sa.Column("target_type", sa.String(length=60), nullable=True),
        sa.Column("target_id", sa.String(length=64), nullable=True),
        sa.Column("details_json", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.ForeignKeyConstraint(["admin_user_id"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_admin_audit_logs_admin_user_id", "admin_audit_logs", ["admin_user_id"], unique=False)
    op.create_index("ix_admin_audit_logs_action", "admin_audit_logs", ["action"], unique=False)
    op.create_index("ix_admin_audit_logs_created_at", "admin_audit_logs", ["created_at"], unique=False)

    with op.batch_alter_table("users") as batch_op:
        batch_op.add_column(sa.Column("is_admin", sa.Boolean(), nullable=False, server_default=sa.false()))
        batch_op.add_column(sa.Column("custom_daily_ai_limit", sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column("token_version", sa.Integer(), nullable=False, server_default="0"))

    with op.batch_alter_table("user_settings") as batch_op:
        batch_op.add_column(sa.Column("shared_model_id", GUID(), nullable=True))
        batch_op.create_foreign_key(
            "fk_user_settings_shared_model_id",
            "shared_ai_models",
            ["shared_model_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    with op.batch_alter_table("user_settings") as batch_op:
        batch_op.drop_constraint("fk_user_settings_shared_model_id", type_="foreignkey")
        batch_op.drop_column("shared_model_id")

    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_column("token_version")
        batch_op.drop_column("custom_daily_ai_limit")
        batch_op.drop_column("is_admin")

    op.drop_index("ix_admin_audit_logs_created_at", table_name="admin_audit_logs")
    op.drop_index("ix_admin_audit_logs_action", table_name="admin_audit_logs")
    op.drop_index("ix_admin_audit_logs_admin_user_id", table_name="admin_audit_logs")
    op.drop_table("admin_audit_logs")

    op.drop_table("platform_daily_ai_usages")

    op.drop_index("ix_user_daily_ai_usages_usage_date", table_name="user_daily_ai_usages")
    op.drop_index("ix_user_daily_ai_usages_user_id", table_name="user_daily_ai_usages")
    op.drop_table("user_daily_ai_usages")

    op.drop_index("ix_shared_ai_models_priority", table_name="shared_ai_models")
    op.drop_index("ix_shared_ai_models_provider_id", table_name="shared_ai_models")
    op.drop_table("shared_ai_models")

    op.drop_index("ix_shared_ai_keys_provider_id", table_name="shared_ai_keys")
    op.drop_table("shared_ai_keys")

    op.drop_index("ix_shared_ai_providers_priority", table_name="shared_ai_providers")
    op.drop_table("shared_ai_providers")

    op.drop_table("platform_ai_configs")
