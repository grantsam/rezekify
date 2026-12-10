"""Tests for Alembic database migrations and schema lifecycle."""

import json
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect
from sqlalchemy.pool import StaticPool


def test_upgrade_and_downgrade_cycle(tmp_path: Path):
    """Verify clean upgrade to head, inspection of tables/columns, downgrade to base, and re-upgrade idempotency."""
    db_path = tmp_path / "test_migration.db"
    db_url = f"sqlite:///{db_path.as_posix()}"

    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", db_url)

    # 1. Upgrade to head
    command.upgrade(cfg, "head")

    expected_tables = {
        "users",
        "accounts",
        "categories",
        "vaults",
        "transactions",
        "ledger_entries",
    }

    engine = sa.create_engine(db_url)
    try:
        inspector = sa.inspect(engine)
        table_names = set(inspector.get_table_names())
        assert expected_tables.issubset(table_names), f"Missing tables after upgrade: {expected_tables - table_names}"
        assert "alembic_version" in table_names

        # Verify ledger_entries.amount column exists and has numeric type
        columns = inspector.get_columns("ledger_entries")
        amount_col = next((col for col in columns if col["name"] == "amount"), None)
        assert amount_col is not None, "Column 'amount' not found in ledger_entries"
        assert isinstance(amount_col["type"], (sa.Numeric, sa.types.Numeric)) or "NUMERIC" in str(amount_col["type"]).upper()
    finally:
        engine.dispose()

    # 2. Downgrade to base
    command.downgrade(cfg, "base")

    engine = sa.create_engine(db_url)
    try:
        inspector = sa.inspect(engine)
        remaining_tables = set(inspector.get_table_names())
        for table in expected_tables:
            assert table not in remaining_tables, f"Table '{table}' still exists after downgrade"
    finally:
        engine.dispose()

    # 3. Upgrade to head again (idempotency)
    command.upgrade(cfg, "head")

    engine = sa.create_engine(db_url)
    try:
        inspector = sa.inspect(engine)
        recreated_tables = set(inspector.get_table_names())
        assert expected_tables.issubset(recreated_tables), f"Missing tables on re-upgrade: {expected_tables - recreated_tables}"
        assert "alembic_version" in recreated_tables
    finally:
        engine.dispose()


@pytest.fixture
def migration_engine():
    """Provides an isolated in-memory SQLite engine for migration tests."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    yield engine
    engine.dispose()


@pytest.fixture
def alembic_config(migration_engine):
    """Provides an Alembic Config pointing to alembic.ini bound to test engine."""
    root_dir = Path(__file__).resolve().parent.parent
    ini_path = root_dir / "alembic.ini"
    cfg = Config(str(ini_path))
    cfg.attributes["target_engine"] = migration_engine
    return cfg


def test_migration_upgrade_and_downgrade_lifecycle(alembic_config, migration_engine):
    """Verifies that upgrade('head') creates all 6 tables and downgrade('base') cleanly removes them."""
    # 1. Run upgrade to head
    command.upgrade(alembic_config, "head")

    inspector = inspect(migration_engine)
    tables = set(inspector.get_table_names())

    expected_tables = {
        "users",
        "accounts",
        "vaults",
        "categories",
        "transactions",
        "ledger_entries",
        "alembic_version",
    }
    assert expected_tables.issubset(tables), f"Missing tables after upgrade: {expected_tables - tables}"

    # Verify column definitions and types on accounts
    account_cols = {col["name"]: col for col in inspector.get_columns("accounts")}
    assert "current_balance" in account_cols
    assert "account_type" in account_cols
    assert "user_id" in account_cols

    # Verify column definitions on ledger_entries
    ledger_cols = {col["name"]: col for col in inspector.get_columns("ledger_entries")}
    assert "amount" in ledger_cols
    assert "entry_type" in ledger_cols
    assert "transaction_id" in ledger_cols

    # 2. Run downgrade to base
    command.downgrade(alembic_config, "base")

    inspector_after = inspect(migration_engine)
    remaining_tables = set(inspector_after.get_table_names())
    domain_tables = {
        "users",
        "accounts",
        "vaults",
        "categories",
        "transactions",
        "ledger_entries",
    }
    assert domain_tables.isdisjoint(remaining_tables), f"Tables not cleanly dropped: {domain_tables & remaining_tables}"


def test_migration_005_maps_gemini_groq_to_custom(tmp_path: Path):
    """005 upgrade adds columns and remaps legacy GEMINI/GROQ rows to CUSTOM/OPENAI."""
    db_path = tmp_path / "test_005.db"
    db_url = f"sqlite:///{db_path.as_posix()}"

    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", db_url)

    # Upgrade only up to 004 so we can seed legacy rows
    command.upgrade(cfg, "004_add_performance_indexes")

    engine = sa.create_engine(db_url)
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO users (id, email, password_hash, full_name, monthly_cycle_day, currency) "
            "VALUES ('u1', 'a@b.co', 'h', 'A', 1, 'IDR'), ('u2', 'c@d.co', 'h', 'C', 1, 'IDR')"
        ))
        conn.execute(sa.text(
            "INSERT INTO user_settings (id, user_id, ai_provider, ai_model, is_custom_ai_enabled) "
            "VALUES ('s1', 'u1', 'GEMINI', 'gemini-2.5-pro', 1), "
            "('s2', 'u2', 'GROQ', 'llama-3.3-70b-versatile', 1)"
        ))

    # Upgrade to head (runs 005)
    command.upgrade(cfg, "head")

    with engine.connect() as conn:
        rows = conn.execute(sa.text(
            "SELECT user_id, ai_provider, ai_protocol, ai_base_url FROM user_settings ORDER BY user_id"
        )).fetchall()
    engine.dispose()

    by_user = {r[0]: r for r in rows}
    assert by_user["u1"][1] == "CUSTOM"
    assert by_user["u1"][2] == "OPENAI"
    assert by_user["u1"][3] == "https://generativelanguage.googleapis.com/v1beta/openai"
    assert by_user["u2"][1] == "CUSTOM"
    assert by_user["u2"][2] == "OPENAI"
    assert by_user["u2"][3] == "https://api.groq.com/openai/v1"


def test_migration_006_chat_messages_schema(tmp_path: Path):
    """006 upgrade creates chat_messages table and indexes, downgrade removes it."""
    db_path = tmp_path / "test_006.db"
    db_url = f"sqlite:///{db_path.as_posix()}"

    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", db_url)

    command.upgrade(cfg, "head")

    engine = sa.create_engine(db_url)
    try:
        inspector = sa.inspect(engine)
        assert "chat_messages" in inspector.get_table_names()

        columns = {c["name"]: c for c in inspector.get_columns("chat_messages")}
        assert set(columns.keys()) == {
            "id", "user_id", "role", "content", "transaction_id", "metadata_json", "created_at"
        }

        indexes = {idx["name"]: idx for idx in inspector.get_indexes("chat_messages")}
        assert "ix_chat_messages_user_id" in indexes
        assert "ix_chat_messages_transaction_id" in indexes
        assert "idx_chat_messages_user_created" in indexes
        assert indexes["idx_chat_messages_user_created"]["column_names"] == ["user_id", "created_at"]
    finally:
        engine.dispose()

    # Downgrade back to 005
    command.downgrade(cfg, "005_multi_provider_byok")

    engine = sa.create_engine(db_url)
    try:
        inspector = sa.inspect(engine)
        assert "chat_messages" not in inspector.get_table_names()
    finally:
        engine.dispose()


def test_migration_009_multi_byok_profiles_migrates_legacy_and_downgrades(tmp_path: Path):
    db_path = tmp_path / "test_009.db"
    db_url = f"sqlite:///{db_path.as_posix()}"
    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", db_url)
    command.upgrade(cfg, "008")

    engine = sa.create_engine(db_url)
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO users (id, email, password_hash, full_name, monthly_cycle_day, currency) "
            "VALUES ('u1', 'byok@test.id', 'h', 'U1', 1, 'IDR')"
        ))
        conn.execute(sa.text(
            "INSERT INTO user_settings (id, user_id, ai_provider, ai_protocol, ai_base_url, ai_model, encrypted_api_key, key_hint, is_custom_ai_enabled, created_at, updated_at) "
            "VALUES ('s1', 'u1', 'CUSTOM', 'OPENAI', 'https://api.openai.com/v1', 'gpt-4o-mini', 'enc-blob', '...9999', 1, '2026-10-01', '2026-10-01')"
        ))

    command.upgrade(cfg, "head")
    with engine.connect() as conn:
        row = conn.execute(sa.text(
            "SELECT active_profile_id, byok_profiles_json FROM user_settings WHERE id = 's1'"
        )).fetchone()
        assert row is not None and row[0]
        profiles = json.loads(row[1])
        assert len(profiles) == 1
        assert profiles[0]["id"] == row[0]
        assert profiles[0]["base_url"] == "https://api.openai.com/v1"
        assert profiles[0]["models"] == ["gpt-4o-mini"]
        assert profiles[0]["keys"][0]["encrypted_key"] == "enc-blob"

    command.downgrade(cfg, "008")
    cols = {c["name"] for c in sa.inspect(engine).get_columns("user_settings")}
    assert "active_profile_id" not in cols
    assert "byok_profiles_json" not in cols
    engine.dispose()


def test_migration_009_system_and_empty_rows(tmp_path: Path):
    db_path = tmp_path / "test_009_edges.db"
    db_url = f"sqlite:///{db_path.as_posix()}"
    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", db_url)
    command.upgrade(cfg, "008")

    engine = sa.create_engine(db_url)
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO users (id, email, password_hash, full_name, monthly_cycle_day, currency) "
            "VALUES ('u1', 'syskey@test.id', 'h', 'U1', 1, 'IDR'), "
            "('u2', 'empty@test.id', 'h', 'U2', 1, 'IDR')"
        ))
        conn.execute(sa.text(
            "INSERT INTO user_settings (id, user_id, ai_provider, ai_protocol, ai_base_url, ai_model, encrypted_api_key, key_hint, is_custom_ai_enabled, created_at, updated_at) "
            "VALUES ('s1', 'u1', 'SYSTEM', 'ANTHROPIC', 'https://api.anthropic.com', 'claude-3-5-sonnet', 'enc-sys', '...1234', 0, '2026-10-01', '2026-10-01'), "
            "('s2', 'u2', 'SYSTEM', NULL, NULL, 'gemini-2.5-flash', NULL, NULL, 0, '2026-10-01', '2026-10-01')"
        ))

    command.upgrade(cfg, "head")
    with engine.connect() as conn:
        rows = {
            r[0]: (r[1], r[2])
            for r in conn.execute(sa.text(
                "SELECT id, active_profile_id, byok_profiles_json FROM user_settings"
            )).fetchall()
        }

    assert rows["s1"][0] is None
    profiles = json.loads(rows["s1"][1])
    assert len(profiles) == 1
    assert profiles[0]["name"] == "Profil Utama"
    assert profiles[0]["protocol"] == "ANTHROPIC"
    assert profiles[0]["active_key_id"] == profiles[0]["keys"][0]["id"]
    assert profiles[0]["keys"][0]["key_hint"] == "...1234"
    assert rows["s2"] == (None, None)
    engine.dispose()


def test_migration_010_google_oauth_and_downgrade_with_null_password(tmp_path: Path):
    """010 makes password_hash nullable, adds unique google_sub, and cleanly downgrades NULL password_hash rows."""
    db_path = tmp_path / "test_010.db"
    db_url = f"sqlite:///{db_path.as_posix()}"
    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", db_url)

    command.upgrade(cfg, "009")

    engine = sa.create_engine(db_url)
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO users (id, email, password_hash, full_name, monthly_cycle_day, currency) "
            "VALUES ('u-pass', 'pass@test.id', 'hashed', 'Pass User', 1, 'IDR')"
        ))

    command.upgrade(cfg, "head")

    inspector = sa.inspect(engine)
    cols = {c["name"]: c for c in inspector.get_columns("users")}
    assert "google_sub" in cols
    assert cols["google_sub"]["nullable"] is True
    assert cols["password_hash"]["nullable"] is True

    indexes = {idx["name"]: idx for idx in inspector.get_indexes("users")}
    assert "ix_users_google_sub" in indexes
    assert indexes["ix_users_google_sub"]["unique"] in (1, True)
    assert indexes["ix_users_google_sub"]["column_names"] == ["google_sub"]

    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO users (id, email, password_hash, full_name, google_sub, monthly_cycle_day, currency) "
            "VALUES ('u-google', 'google@test.id', NULL, 'Google User', 'google-sub-123', 1, 'IDR')"
        ))

    command.downgrade(cfg, "009")

    inspector_after = sa.inspect(engine)
    cols_after = {c["name"]: c for c in inspector_after.get_columns("users")}
    assert "google_sub" not in cols_after
    assert cols_after["password_hash"]["nullable"] is False
    indexes_after = {idx["name"] for idx in inspector_after.get_indexes("users")}
    assert "ix_users_google_sub" not in indexes_after

    with engine.connect() as conn:
        row = conn.execute(sa.text(
            "SELECT password_hash FROM users WHERE id = 'u-google'"
        )).fetchone()
        assert row is not None
        assert row[0] == "!google-oauth-only"

    engine.dispose()


def test_migration_011_admin_shared_ai_quota_and_clean_downgrade_with_rows(tmp_path: Path):
    """011 upgrades users/user_settings + creates 7 new tables, downgrades cleanly to base & re-upgrades with existing rows."""
    db_path = tmp_path / "test_011.db"
    db_url = f"sqlite:///{db_path.as_posix()}"
    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", db_url)

    # Seed existing users & user_settings at 010 before running 011
    command.upgrade(cfg, "010")
    engine = sa.create_engine(db_url)
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO users (id, email, password_hash, full_name, monthly_cycle_day, currency) "
            "VALUES ('u-011', 'existing011@rezekify.id', 'hashed', 'Existing 011', 1, 'IDR')"
        ))
        conn.execute(sa.text(
            "INSERT INTO user_settings (id, user_id, ai_provider, ai_model, is_custom_ai_enabled, created_at, updated_at) "
            "VALUES ('s-011', 'u-011', 'SYSTEM', 'gemini-2.5-flash', 0, '2026-12-01', '2026-12-01')"
        ))

    # Upgrade to head (011)
    command.upgrade(cfg, "head")

    inspector = sa.inspect(engine)
    table_names = set(inspector.get_table_names())
    new_tables = {
        "platform_ai_configs",
        "shared_ai_providers",
        "shared_ai_keys",
        "shared_ai_models",
        "user_daily_ai_usages",
        "platform_daily_ai_usages",
        "admin_audit_logs",
    }
    assert new_tables.issubset(table_names), f"Missing tables: {new_tables - table_names}"

    users_cols = {c["name"]: c for c in inspector.get_columns("users")}
    assert "is_admin" in users_cols
    assert users_cols["is_admin"]["nullable"] is False
    assert "custom_daily_ai_limit" in users_cols
    assert users_cols["custom_daily_ai_limit"]["nullable"] is True
    assert "token_version" in users_cols
    assert users_cols["token_version"]["nullable"] is False

    settings_cols = {c["name"]: c for c in inspector.get_columns("user_settings")}
    assert "shared_model_id" in settings_cols
    assert settings_cols["shared_model_id"]["nullable"] is True

    with engine.connect() as conn:
        row = conn.execute(sa.text(
            "SELECT u.is_admin, u.custom_daily_ai_limit, u.token_version, s.shared_model_id "
            "FROM users u JOIN user_settings s ON s.user_id = u.id WHERE u.id = 'u-011'"
        )).fetchone()
        assert row is not None
        assert row[0] in (0, False)
        assert row[1] is None
        assert row[2] == 0
        assert row[3] is None

    # Verify unique constraint on user_daily_ai_usages(user_id, usage_date)
    uqs = {uq["name"]: uq for uq in inspector.get_unique_constraints("user_daily_ai_usages")}
    assert "uq_user_daily_ai_usage" in uqs
    assert uqs["uq_user_daily_ai_usage"]["column_names"] == ["user_id", "usage_date"]

    # Downgrade 011 -> 010 drops token_version and 011 tables cleanly while preserving rows
    command.downgrade(cfg, "010")
    inspector_010 = sa.inspect(engine)
    users_cols_010 = {c["name"] for c in inspector_010.get_columns("users")}
    assert "token_version" not in users_cols_010
    assert "is_admin" not in users_cols_010
    assert "custom_daily_ai_limit" not in users_cols_010
    assert new_tables.isdisjoint(set(inspector_010.get_table_names()))

    # Re-upgrade to head, then downgrade cleanly to base even with existing rows, then re-upgrade to head
    command.upgrade(cfg, "head")
    command.downgrade(cfg, "base")
    inspector_base = sa.inspect(engine)
    remaining_tables = set(inspector_base.get_table_names())
    assert new_tables.isdisjoint(remaining_tables)
    assert "users" not in remaining_tables
    assert "user_settings" not in remaining_tables

    command.upgrade(cfg, "head")
    inspector_reup = sa.inspect(engine)
    assert new_tables.issubset(set(inspector_reup.get_table_names()))
    engine.dispose()




