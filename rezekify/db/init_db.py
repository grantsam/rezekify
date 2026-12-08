"""Database schema initialization and migration bootstrap runner."""

from pathlib import Path
import time
from typing import Optional

from alembic import command
from alembic.config import Config
import sqlalchemy as sa
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import OperationalError

from rezekify.db.models import Base, GUID
from rezekify.db.session import engine as default_engine


def get_alembic_config(db_engine: Engine) -> Config:
    """Bind Alembic to the supplied engine without rendering its URL."""
    root_dir = Path(__file__).resolve().parent.parent.parent
    ini_path = root_dir / "alembic.ini"
    if not ini_path.exists():
        ini_path = Path("alembic.ini").resolve()
    cfg = Config(str(ini_path))
    cfg.attributes["connection"] = db_engine
    cfg.attributes["target_engine"] = db_engine
    return cfg


def _legacy_metadata() -> sa.MetaData:
    """Fixed complete 001/002 definitions, independent of later model columns."""
    metadata = sa.MetaData()
    guid = GUID()
    money = sa.Numeric(15, 2)
    timestamp = sa.DateTime(timezone=True)
    columns = {
        "users": [
            ("id", guid, False), ("email", sa.String(255), False),
            ("password_hash", sa.String(255), False), ("full_name", sa.String(100), False),
            ("telegram_chat_id", sa.BigInteger(), True), ("telegram_pairing_code", sa.String(32), True),
            ("pairing_code_expires_at", timestamp, True), ("monthly_cycle_day", sa.Integer(), False),
            ("currency", sa.String(3), False), ("created_at", timestamp, True),
        ],
        "accounts": [
            ("id", guid, False), ("user_id", guid, False), ("name", sa.String(100), False),
            ("account_type", sa.String(9), False), ("current_balance", money, False),
            ("is_active", sa.Boolean(), True), ("created_at", timestamp, True),
        ],
        "vaults": [
            ("id", guid, False), ("user_id", guid, False), ("name", sa.String(100), False),
            ("vault_type", sa.String(10), False), ("target_amount", money, False),
            ("allocated_amount", money, False), ("target_date", sa.Date(), True),
            ("is_locked", sa.Boolean(), True), ("created_at", timestamp, True),
        ],
        "categories": [
            ("id", guid, False), ("user_id", guid, False), ("name", sa.String(50), False),
            ("category_type", sa.String(7), False), ("icon", sa.String(50), True),
            ("color", sa.String(20), True),
        ],
        "transactions": [
            ("id", guid, False), ("user_id", guid, False), ("description", sa.Text(), False),
            ("raw_input_text", sa.Text(), True), ("receipt_image_url", sa.String(512), True),
            ("source_channel", sa.String(20), False), ("transaction_date", timestamp, True),
            ("created_at", timestamp, True),
        ],
        "ledger_entries": [
            ("id", guid, False), ("transaction_id", guid, False), ("user_id", guid, False),
            ("account_id", guid, True), ("category_id", guid, True), ("vault_id", guid, True),
            ("entry_type", sa.String(6), False), ("amount", money, False),
        ],
        "user_settings": [
            ("id", guid, False), ("user_id", guid, False), ("ai_provider", sa.String(20), False),
            ("ai_model", sa.String(100), False), ("encrypted_api_key", sa.Text(), True),
            ("key_hint", sa.String(16), True), ("is_custom_ai_enabled", sa.Boolean(), False),
            ("created_at", timestamp, False), ("updated_at", timestamp, False),
        ],
    }
    for name, definition in columns.items():
        table = sa.Table(name, metadata, *[
            sa.Column(column, kind, nullable=nullable, primary_key=column == "id")
            for column, kind, nullable in definition
        ])
        if name != "users":
            table.append_constraint(sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"))
    for column in ("email", "telegram_chat_id", "telegram_pairing_code"):
        metadata.tables["users"].append_constraint(sa.UniqueConstraint(column))
    metadata.tables["user_settings"].append_constraint(sa.UniqueConstraint("user_id"))
    for column, target, ondelete in (
        ("transaction_id", "transactions.id", "CASCADE"),
        ("account_id", "accounts.id", None), ("category_id", "categories.id", None),
        ("vault_id", "vaults.id", None),
    ):
        metadata.tables["ledger_entries"].append_constraint(sa.ForeignKeyConstraint([column], [target], ondelete=ondelete))
    return metadata


def _schema_signature(metadata: sa.MetaData, conn: Connection) -> dict:
    """Compare structural guarantees, not names/defaults or non-unique indexes."""
    return {
        name: (
            {column.name: (column.type.compile(dialect=conn.dialect), column.nullable) for column in table.columns},
            tuple(column.name for column in table.primary_key.columns),
            {
                (tuple(fk.column_keys), tuple(element.target_fullname for element in fk.elements), fk.ondelete, fk.onupdate)
                for fk in table.foreign_key_constraints
            },
            {tuple(column.name for column in constraint.columns) for constraint in table.constraints if isinstance(constraint, sa.UniqueConstraint)}
            | {
                tuple(column.name for column in index.columns)
                for index in table.indexes
                if index.unique and index.dialect_options[conn.dialect.name].get("where") is None
            },
        )
        for name, table in metadata.tables.items()
    }


def _unversioned_revision(conn: Connection) -> str:
    actual = sa.MetaData()
    actual.reflect(bind=conn)
    signature = _schema_signature(actual, conn)
    if signature == _schema_signature(Base.metadata, conn):
        return "head"
    legacy = _legacy_metadata()
    if signature == _schema_signature(legacy, conn):
        return "002_user_settings_and_byok"
    legacy.remove(legacy.tables["user_settings"])
    if signature == _schema_signature(legacy, conn):
        return "001_initial_schema"
    raise RuntimeError(
        "Unrecognized unversioned schema; expected complete 001, complete 002, or current Base.metadata. "
        "Restore a supported schema or reconcile it manually before startup; no schema changes or stamp were applied."
    )


def init_db(
    target_engine: Optional[Engine] = None,
    max_retries: int = 30,
    retry_interval: float = 2.0,
) -> bool:
    """Retry connection establishment only; propagate migration/adoption failures."""
    db_engine = target_engine or default_engine
    for attempt in range(1, max_retries + 1):
        try:
            conn = db_engine.connect()
        except OperationalError:
            if attempt == max_retries:
                raise
            print(f"[Schema Boot] Database not ready (attempt {attempt}/{max_retries}); retrying in {retry_interval}s.")
            time.sleep(retry_interval)
            continue

        with conn, conn.begin():
            cfg = get_alembic_config(db_engine)
            cfg.attributes["connection"] = conn
            table_names = set(sa.inspect(conn).get_table_names())
            if table_names and "alembic_version" not in table_names:
                command.stamp(cfg, _unversioned_revision(conn))
            command.upgrade(cfg, "head")
        print("[Schema Boot] Database migrations are up to date.")
        return True
    return False


def bootstrap_database(
    target_engine: Optional[Engine] = None,
    max_retries: int = 30,
    retry_interval: float = 2.0,
) -> bool:
    """Alias for init_db."""
    return init_db(target_engine=target_engine, max_retries=max_retries, retry_interval=retry_interval)


if __name__ == "__main__":
    init_db()
