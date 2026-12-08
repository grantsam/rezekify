"""Tests for database initialization script and entrypoint bootstrap."""

from pathlib import Path
from unittest.mock import MagicMock
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
import sqlalchemy as sa
from sqlalchemy.exc import OperationalError
from sqlalchemy.pool import StaticPool

from rezekify.db.init_db import init_db
from rezekify.db.models import Base


def test_init_db_fresh_database():
    """Verifies that init_db on a fresh empty database runs Alembic migrations and creates all 6 tables + alembic_version."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    result = init_db(target_engine=engine, max_retries=3, retry_interval=0.01)
    assert result is True

    inspector = inspect(engine)
    table_names = set(inspector.get_table_names())
    expected_tables = {
        "users",
        "accounts",
        "vaults",
        "categories",
        "transactions",
        "ledger_entries",
        "alembic_version",
    }
    assert expected_tables.issubset(table_names), f"Missing tables after init_db: {expected_tables - table_names}"


def test_init_db_unversioned_existing_tables():
    """Verifies that an existing unversioned database (created via create_all) is safely stamped with head."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    # Pre-populate tables without Alembic (simulating legacy unversioned database)
    Base.metadata.create_all(bind=engine)
    inspector_before = inspect(engine)
    assert "users" in inspector_before.get_table_names()
    assert "alembic_version" not in inspector_before.get_table_names()

    result = init_db(target_engine=engine, max_retries=3, retry_interval=0.01)
    assert result is True

    inspector_after = inspect(engine)
    table_names = set(inspector_after.get_table_names())
    assert "alembic_version" in table_names
    assert "users" in table_names
    assert "accounts" in table_names
    with engine.connect() as conn:
        assert conn.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == ScriptDirectory.from_config(Config("alembic.ini")).get_current_head()
    engine.dispose()


def test_init_db_idempotency():
    """Verifies that calling init_db twice on the same database succeeds without errors."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    # First execution: fresh database
    first_result = init_db(target_engine=engine, max_retries=3, retry_interval=0.01)
    assert first_result is True

    # Second execution: versioned database
    second_result = init_db(target_engine=engine, max_retries=3, retry_interval=0.01)
    assert second_result is True

    inspector = inspect(engine)
    assert "alembic_version" in inspector.get_table_names()
    assert "users" in inspector.get_table_names()


def test_init_db_retry_on_operational_error(monkeypatch):
    """Verifies that init_db retries on transient operational error."""
    engine = create_engine("sqlite:///:memory:", poolclass=StaticPool)
    connection = engine.connect()
    connect = MagicMock(side_effect=[
        OperationalError("connection failed", {}, Exception("Database starting")),
        connection,
    ])
    monkeypatch.setattr(engine, "connect", connect)

    assert init_db(target_engine=engine, max_retries=3, retry_interval=0) is True
    assert connect.call_count == 2
    monkeypatch.undo()
    assert "users" in inspect(engine).get_table_names()
    engine.dispose()


def test_init_db_migration_failure_propagates_without_fallback(monkeypatch, tmp_path):
    engine = create_engine(f"sqlite:///{(tmp_path / 'failure.db').as_posix()}")
    upgrade = MagicMock(side_effect=RuntimeError("Simulated Alembic failure"))
    create_all = MagicMock()
    stamp = MagicMock()
    monkeypatch.setattr("rezekify.db.init_db.get_alembic_config", lambda engine: Config())
    monkeypatch.setattr(command, "upgrade", upgrade)
    monkeypatch.setattr(command, "stamp", stamp)
    monkeypatch.setattr(Base.metadata, "create_all", create_all)

    with pytest.raises(RuntimeError, match="Simulated Alembic failure"):
        init_db(target_engine=engine, max_retries=3, retry_interval=0)

    upgrade.assert_called_once()
    create_all.assert_not_called()
    stamp.assert_not_called()
    assert inspect(engine).get_table_names() == []
    engine.dispose()


def test_migration_failure_is_not_connection_retry(monkeypatch):
    engine = create_engine("sqlite:///:memory:", poolclass=StaticPool)
    upgrade = MagicMock(side_effect=OperationalError("upgrade failed", {}, Exception("migration failed")))
    monkeypatch.setattr("rezekify.db.init_db.get_alembic_config", lambda engine: Config())
    monkeypatch.setattr(command, "stamp", MagicMock())
    monkeypatch.setattr(command, "upgrade", upgrade)

    with pytest.raises(OperationalError, match="migration failed"):
        init_db(target_engine=engine, max_retries=3, retry_interval=0)

    upgrade.assert_called_once()
    assert inspect(engine).get_table_names() == []
    engine.dispose()


def test_init_db_exhausts_retries_raises():
    """Verifies that init_db raises OperationalError when max_retries exceeded."""
    mock_engine = MagicMock()
    mock_engine.connect.side_effect = OperationalError(
        "connection refused", {}, Exception("Database offline")
    )

    with pytest.raises(OperationalError):
        init_db(target_engine=mock_engine, max_retries=2, retry_interval=0.01)

    assert mock_engine.connect.call_count == 2


def test_entrypoint_script_executable():
    """Verifies entrypoint shell script structure, invocations, and UNIX LF line endings."""
    script_path = Path("docker/backend/docker-entrypoint.sh")
    assert script_path.exists(), "docker-entrypoint.sh must exist"
    raw_bytes = script_path.read_bytes()
    assert b"\r\n" not in raw_bytes, "docker-entrypoint.sh must use UNIX LF line endings"

    content = raw_bytes.decode("utf-8")
    assert content.startswith("#!/usr/bin/env bash")
    assert "set -eo pipefail" in content
    assert "python -m rezekify.db.init_db" in content
    assert "exec uvicorn rezekify.api.main:app" in content


def test_init_db_unversioned_without_user_settings_stamps_001_and_upgrades_head():
    """Verifies that an unversioned database at 001 schema stamps 001 and executes pending migrations to head."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    cfg = Config("alembic.ini")
    cfg.attributes["connection"] = engine
    cfg.attributes["target_engine"] = engine

    # Upgrade to 001 only and remove alembic_version table
    command.upgrade(cfg, "001_initial_schema")
    with engine.connect() as conn:
        conn.execute(text("DROP TABLE alembic_version;"))
        conn.commit()

    result = init_db(target_engine=engine, max_retries=3, retry_interval=0.01)
    assert result is True

    inspector = inspect(engine)
    table_names = set(inspector.get_table_names())
    assert "user_settings" in table_names
    assert "alembic_version" in table_names

    user_cols = {col["name"] for col in inspector.get_columns("users")}
    assert "safe_runway_threshold" in user_cols


def test_init_db_unversioned_with_user_settings_stamps_002_and_upgrades_head():
    """Verifies that an unversioned database at 002 schema stamps 002 and executes 003 to head."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    cfg = Config("alembic.ini")
    cfg.attributes["connection"] = engine
    cfg.attributes["target_engine"] = engine

    # Upgrade to 002 only and remove alembic_version table
    command.upgrade(cfg, "002_user_settings_and_byok")
    with engine.connect() as conn:
        conn.execute(text("DROP TABLE alembic_version;"))
        conn.commit()

    result = init_db(target_engine=engine, max_retries=3, retry_interval=0.01)
    assert result is True

    inspector = inspect(engine)
    table_names = set(inspector.get_table_names())
    assert "user_settings" in table_names
    assert "alembic_version" in table_names

    user_cols = {col["name"] for col in inspector.get_columns("users")}
    assert "safe_runway_threshold" in user_cols


def test_unknown_legacy_schema_rejected(monkeypatch):
    engine = create_engine("sqlite:///:memory:", poolclass=StaticPool)
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE users (id CHAR(36) PRIMARY KEY, email VARCHAR(255) NOT NULL)"))
    stamp = MagicMock()
    monkeypatch.setattr(command, "stamp", stamp)

    with pytest.raises(RuntimeError, match="[Uu]nrecognized.*schema"):
        init_db(target_engine=engine, max_retries=1)

    stamp.assert_not_called()
    assert set(inspect(engine).get_table_names()) == {"users"}
    assert {c["name"] for c in inspect(engine).get_columns("users")} == {"id", "email"}
    engine.dispose()


@pytest.mark.parametrize("revision", ["001_initial_schema", "002_user_settings_and_byok", "metadata"])
@pytest.mark.parametrize("defect", [
    "missing_column", "extra_column", "money_type", "money_scale", "nullable",
    "primary_key", "tenant_foreign_key", "uniqueness", "partial_uniqueness", "extra_table", "mixed_revision",
])
def test_unversioned_schema_drift_is_rejected_without_repair(revision, defect, monkeypatch):
    engine = create_engine("sqlite:///:memory:", poolclass=StaticPool)
    if revision == "metadata":
        Base.metadata.create_all(engine)
    else:
        cfg = Config("alembic.ini")
        cfg.attributes["connection"] = engine
        command.upgrade(cfg, revision)
        with engine.begin() as conn:
            conn.execute(text("DROP TABLE alembic_version"))

    with engine.begin() as conn:
        ops = Operations(MigrationContext.configure(conn))
        with ops.batch_alter_table("accounts", naming_convention={"fk": "fk_%(table_name)s_%(column_0_name)s", "pk": "pk_%(table_name)s"}) as batch:
            if defect == "missing_column":
                batch.drop_column("created_at")
            elif defect == "extra_column":
                batch.add_column(sa.Column("unknown", sa.String(10)))
            elif defect == "money_type":
                batch.alter_column("current_balance", type_=sa.String(15))
            elif defect == "money_scale":
                batch.alter_column("current_balance", type_=sa.Numeric(15, 3))
            elif defect == "nullable":
                batch.alter_column("user_id", nullable=True)
            elif defect == "primary_key":
                batch.drop_constraint("pk_accounts", type_="primary")
            elif defect == "tenant_foreign_key":
                batch.drop_constraint("fk_accounts_user_id", type_="foreignkey")
        if defect in {"uniqueness", "partial_uniqueness"}:
            conn.execute(text("DROP INDEX ix_users_email"))
            if defect == "partial_uniqueness":
                conn.execute(text("CREATE UNIQUE INDEX ix_users_email ON users(email) WHERE email LIKE '%@example.com'"))
        elif defect == "extra_table":
            conn.execute(text("CREATE TABLE unexpected (id INTEGER)"))
        elif defect == "mixed_revision":
            if revision == "metadata":
                ops.drop_column("users", "safe_runway_threshold")
            else:
                ops.add_column("users", sa.Column("safe_runway_threshold", sa.Numeric(15, 2)))
        before = conn.execute(text("SELECT name, sql FROM sqlite_master ORDER BY name")).all()

    stamp = MagicMock()
    monkeypatch.setattr(command, "stamp", stamp)
    with pytest.raises(RuntimeError, match="[Uu]nrecognized.*schema"):
        init_db(target_engine=engine, max_retries=1)
    stamp.assert_not_called()
    with engine.connect() as conn:
        assert conn.execute(text("SELECT name, sql FROM sqlite_master ORDER BY name")).all() == before
    engine.dispose()


def test_versioned_partial_schema_is_not_repaired():
    engine = create_engine("sqlite:///:memory:", poolclass=StaticPool)
    cfg = Config("alembic.ini")
    cfg.attributes["connection"] = engine
    command.upgrade(cfg, "003_add_safe_runway_threshold")
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE users DROP COLUMN safe_runway_threshold"))
    assert init_db(target_engine=engine, max_retries=1) is True
    # Version markers are authoritative; bootstrap must not invent missing columns.
    assert "safe_runway_threshold" not in {c["name"] for c in inspect(engine).get_columns("users")}
    engine.dispose()
