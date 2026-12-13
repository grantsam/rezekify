"""Tests for Alembic configuration, directory structure, and metadata binding."""

import logging
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, engine_from_config, inspect
from sqlalchemy.engine import URL
from sqlalchemy.pool import StaticPool

from rezekify.db.init_db import get_alembic_config
from rezekify.db.migrations.env import target_metadata


def test_alembic_ini_exists_and_loads():
    """Verifies that alembic.ini exists and can be parsed by Alembic Config."""
    root_dir = Path(__file__).resolve().parent.parent
    ini_path = root_dir / "alembic.ini"
    assert ini_path.exists(), "alembic.ini must exist at project root"

    cfg = Config(str(ini_path))
    script_loc = cfg.get_main_option("script_location")
    assert script_loc is not None
    assert "rezekify/db/migrations" in script_loc or "migrations" in script_loc

    resolved_script_dir = root_dir / script_loc
    assert resolved_script_dir.exists(), f"Script location directory {resolved_script_dir} must exist"


def test_alembic_metadata_contains_all_models():
    """Verifies that target_metadata in env.py binds all 6 domain tables."""
    table_names = set(target_metadata.tables.keys())
    expected_tables = {
        "users",
        "accounts",
        "vaults",
        "categories",
        "transactions",
        "ledger_entries",
    }
    assert expected_tables.issubset(table_names), f"Missing tables in target_metadata: {expected_tables - table_names}"


def test_alembic_script_mako_template_exists():
    """Verifies that script.py.mako template exists and contains required upgrade/downgrade hooks."""
    root_dir = Path(__file__).resolve().parent.parent
    mako_path = root_dir / "rezekify" / "db" / "migrations" / "script.py.mako"
    assert mako_path.exists(), "script.py.mako must exist in migrations directory"

    content = mako_path.read_text(encoding="utf-8")
    assert "def upgrade() -> None:" in content
    assert "def downgrade() -> None:" in content
    assert "revision" in content


@pytest.mark.parametrize("target", ["engine", "connection", "target_engine"])
def test_programmatic_engine_and_connection_are_used_without_url_rendering(monkeypatch, tmp_path, target):
    engine = create_engine("sqlite:///:memory:", poolclass=StaticPool)
    unrelated = tmp_path / "unrelated.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{unrelated.as_posix()}")

    def reject_url_rendering(*args, **kwargs):
        raise AssertionError("Programmatic migration must not render an engine URL")

    monkeypatch.setattr(URL, "__str__", reject_url_rendering)
    monkeypatch.setattr(URL, "render_as_string", reject_url_rendering)
    try:
        cfg = get_alembic_config(engine)
        if target == "connection":
            with engine.begin() as conn:
                cfg.attributes["connection"] = conn
                command.upgrade(cfg, "head")
                assert "users" in inspect(conn).get_table_names()
                assert not conn.closed
        else:
            if target == "target_engine":
                del cfg.attributes["connection"]
            command.upgrade(cfg, "head")
        assert "users" in inspect(engine).get_table_names()
        assert not unrelated.exists()
    finally:
        engine.dispose()


def test_bundled_config_uses_environment_target(monkeypatch, tmp_path):
    target = tmp_path / "environment.db"
    db_url = f"sqlite:///{target.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", db_url)
    engines = []

    def isolated_engine_from_config(configuration, **kwargs):
        if configuration["sqlalchemy.url"] != db_url:
            pytest.fail("Bundled Config ignored the environment target; connection blocked")
        engine = engine_from_config(configuration, **kwargs)
        engines.append(engine)
        return engine

    monkeypatch.setattr("sqlalchemy.engine_from_config", isolated_engine_from_config)
    try:
        command.upgrade(Config("alembic.ini"), "head")
        assert target.exists()
        assert len(engines) == 1
        assert "users" in inspect(engines[0]).get_table_names()
    finally:
        for engine in engines:
            engine.dispose()


def test_explicit_config_url_wins_over_environment(monkeypatch, tmp_path):
    target = tmp_path / "target.db"
    unrelated = tmp_path / "ci.db"
    db_url = f"sqlite:///{target.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{unrelated.as_posix()}")
    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", db_url.replace("%", "%%"))
    command.upgrade(cfg, "head")
    engine = create_engine(db_url)
    try:
        assert "users" in inspect(engine).get_table_names()
        assert not unrelated.exists()
    finally:
        engine.dispose()


def test_percent_escaped_config_url_round_trips(monkeypatch, tmp_path):
    target = tmp_path / "migration%25.db"
    # SQLAlchemy URL renders the path correctly on both supported SQLAlchemy lines.
    url = URL.create("sqlite", database=str(target)).render_as_string(hide_password=False)
    cfg = Config("alembic.ini")
    cfg.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    assert cfg.get_main_option("sqlalchemy.url") == url
    monkeypatch.setenv("DATABASE_URL", "sqlite:///:memory:")
    command.upgrade(cfg, "head")
    assert target.exists()
    engine = create_engine(url)
    try:
        assert "users" in inspect(engine).get_table_names()
    finally:
        engine.dispose()


def test_migration_does_not_disable_application_loggers(tmp_path):
    """Alembic env logging config must not silence app loggers.

    fileConfig defaults to disable_existing_loggers=True, which
    disabled every logger created before a migration ran (e.g.
    rezekify.services.bridge_visitor) -- in production that muted
    application logging after init_db, and in the full test suite
    it emptied caplog for tests running after a migration test.
    """
    app_logger = logging.getLogger("rezekify.services.bridge_visitor")
    app_logger.disabled = False
    engine = create_engine(f"sqlite:///{tmp_path}/loggers.db")
    try:
        command.upgrade(get_alembic_config(engine), "head")
    finally:
        engine.dispose()
    assert app_logger.disabled is False
