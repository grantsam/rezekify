"""multi-profile BYOK columns on user_settings

Revision ID: 009
Revises: 008
Create Date: 2026-12-07
"""
import json
import uuid

from alembic import op
import sqlalchemy as sa

revision = "009"
down_revision = "008"
branch_labels = None
depends_on = None


def _build_legacy_profile(
    protocol: str | None,
    base_url: str,
    model: str | None,
    encrypted_key: str,
    key_hint: str | None,
) -> tuple[str, dict[str, object]]:
    profile_id = str(uuid.uuid4())
    key_id = str(uuid.uuid4())
    profile: dict[str, object] = {
        "id": profile_id,
        "name": "Profil Utama",
        "protocol": protocol or "OPENAI",
        "base_url": base_url,
        "models": [model] if model else [],
        "active_key_id": key_id,
        "keys": [
            {
                "id": key_id,
                "label": "Kunci Utama",
                "encrypted_key": encrypted_key,
                "key_hint": key_hint,
            }
        ],
    }
    return profile_id, profile


def upgrade() -> None:
    with op.batch_alter_table("user_settings") as batch_op:
        batch_op.add_column(sa.Column("active_profile_id", sa.String(length=64), nullable=True))
        batch_op.add_column(sa.Column("byok_profiles_json", sa.Text(), nullable=True))

    conn = op.get_bind()
    rows = conn.execute(
        sa.text(
            "SELECT id, ai_provider, ai_protocol, ai_base_url, ai_model, "
            "encrypted_api_key, key_hint FROM user_settings "
            "WHERE encrypted_api_key IS NOT NULL AND ai_base_url IS NOT NULL"
        )
    ).fetchall()

    for row_id, ai_provider, ai_protocol, ai_base_url, ai_model, encrypted_key, key_hint in rows:
        if not encrypted_key or not ai_base_url:
            continue
        profile_id, profile = _build_legacy_profile(
            ai_protocol, ai_base_url, ai_model, encrypted_key, key_hint
        )
        conn.execute(
            sa.text(
                "UPDATE user_settings "
                "SET byok_profiles_json = :profiles_json, active_profile_id = :active_id "
                "WHERE id = :row_id"
            ),
            {
                "profiles_json": json.dumps([profile]),
                "active_id": profile_id if ai_provider == "CUSTOM" else None,
                "row_id": row_id,
            },
        )


def downgrade() -> None:
    with op.batch_alter_table("user_settings") as batch_op:
        batch_op.drop_column("byok_profiles_json")
        batch_op.drop_column("active_profile_id")
