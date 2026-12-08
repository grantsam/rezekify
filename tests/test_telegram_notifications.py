"""Tests for Telegram /tagihan on-demand inquiry and scheduled 08:00 WIB bill reminders."""

import asyncio
from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock, patch
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from rezekify.api.main import dispatch_daily_bill_reminders
from rezekify.core.timezone import app_today
from rezekify.db.models import Base, User, Vault, VaultType
from rezekify.gateway.telegram_bot import (
    TelegramGateway,
    escape_markdown,
    format_upcoming_bills_message,
)

test_engine = create_engine(
    "sqlite:///:memory:",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
Base.metadata.create_all(bind=test_engine)


@pytest.fixture(autouse=True)
def clean_db():
    Base.metadata.drop_all(bind=test_engine)
    Base.metadata.create_all(bind=test_engine)
    yield


@pytest.fixture
def linked_user():
    db = TestingSessionLocal()
    user = User(
        email="telegram_user@rezekify.test",
        password_hash="pw_hash",
        full_name="Raden Mas Danang",
        telegram_chat_id=12345678,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    db.close()
    return user


def test_telegram_bills_command_unlinked_user():
    """Unlinked chat ID typing /tagihan receives instructions to pair account."""
    db = TestingSessionLocal()
    gateway = TelegramGateway(db=db)
    res = gateway.process_text_message(chat_id=999999, text="/tagihan")
    assert "Akun Telegram Anda belum terhubung ke rezekify" in res
    db.close()


def test_telegram_bills_command_no_bills(linked_user):
    """Linked user with no pending bills receives reassuring confirmation."""
    db = TestingSessionLocal()
    gateway = TelegramGateway(db=db)
    res = gateway.process_text_message(chat_id=linked_user.telegram_chat_id, text="/tagihan")
    assert "✅ Tidak ada tagihan jatuh tempo dalam 7 hari ke depan" in res
    assert "Semua komitmen aman" in res
    db.close()


def test_telegram_bills_command_with_bills(linked_user):
    """Linked user with bills due within 7 days receives formatted breakdown."""
    db = TestingSessionLocal()
    today = app_today()
    vault = Vault(
        user_id=linked_user.id,
        name="Kost Bulanan",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("850000.00"),
        allocated_amount=Decimal("150000.00"),
        target_date=today + timedelta(days=3),
    )
    db.add(vault)
    db.commit()

    gateway = TelegramGateway(db=db)
    res = gateway.process_text_message(chat_id=linked_user.telegram_chat_id, text="/tagihan")
    assert "Daftar Tagihan Mendatang (H-7)" in res
    assert "Kost Bulanan" in res
    assert "3 hari lagi" in res
    assert "Rp 150,000" in res or "150.000" in res
    assert "Rp 850,000" in res or "850.000" in res
    db.close()


@pytest.mark.asyncio
async def test_dispatch_daily_bill_reminders_sends_notification(linked_user):
    """Dispatches Telegram notification for users with upcoming bills and respects token."""
    db = TestingSessionLocal()
    today = date.today()
    vault = Vault(
        user_id=linked_user.id,
        name="WiFi Indihome",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("320000.00"),
        allocated_amount=Decimal("100000.00"),
        target_date=today + timedelta(days=2),
    )
    db.add(vault)
    db.commit()
    db.close()

    mock_response = MagicMock()
    mock_response.raise_for_status.return_value = None
    mock_post = AsyncMock(return_value=mock_response)

    with patch("httpx.AsyncClient.post", mock_post):
        count = await dispatch_daily_bill_reminders(
            today=today,
            session_factory=TestingSessionLocal,
            bot_token="test_bot_token_123",
        )
        assert count == 1
        assert mock_post.await_count == 1
        call_kwargs = mock_post.await_args.kwargs
        assert call_kwargs["json"]["chat_id"] == 12345678
        assert "Pengingat Pagi Rezekify (08:00 WIB)" in call_kwargs["json"]["text"]
        assert "WiFi Indihome" in call_kwargs["json"]["text"]


@pytest.mark.asyncio
async def test_dispatch_daily_bill_reminders_skips_when_no_token():
    """Scheduler silently skips dispatch when bot token is not configured."""
    count = await dispatch_daily_bill_reminders(
        today=date.today(),
        session_factory=TestingSessionLocal,
        bot_token="",
    )
    assert count == 0


def test_telegram_bills_command_alias(linked_user):
    """Linked user typing /bills alias receives same response as /tagihan."""
    db = TestingSessionLocal()
    gateway = TelegramGateway(db=db)
    res = gateway.process_text_message(chat_id=linked_user.telegram_chat_id, text="/bills")
    assert "✅ Tidak ada tagihan jatuh tempo dalam 7 hari ke depan" in res
    db.close()


@pytest.mark.asyncio
async def test_scheduled_bills_notifier_tick_at_0800_wib():
    """scheduled_bills_notifier triggers dispatch at 08:00 WIB and deduplicates same day."""
    from datetime import datetime, timezone
    from rezekify.gateway.telegram_bot import scheduled_bills_notifier

    wib_tz = timezone(timedelta(hours=7))
    simulated_now = datetime(2026, 10, 13, 8, 0, 0, tzinfo=wib_tz)

    dispatched_dates = []

    async def fake_dispatch(today, session_factory=None, bot_token=None):
        dispatched_dates.append(today)
        return 1

    sleep_call_count = 0

    async def fake_sleep(seconds):
        nonlocal sleep_call_count
        sleep_call_count += 1
        if sleep_call_count >= 2:
            raise asyncio.CancelledError()

    with patch("rezekify.gateway.telegram_bot.dispatch_daily_bill_reminders", side_effect=fake_dispatch):
        with patch("rezekify.gateway.telegram_bot.asyncio.sleep", side_effect=fake_sleep):
            with patch("rezekify.gateway.telegram_bot.datetime") as mock_datetime:
                mock_datetime.now.return_value = simulated_now
                mock_datetime.side_effect = lambda *args, **kwargs: datetime(*args, **kwargs)

                task = asyncio.create_task(
                    scheduled_bills_notifier(
                        session_factory=TestingSessionLocal,
                        bot_token="test_token",
                        sleep_interval=0.01,
                    )
                )
                await asyncio.gather(task, return_exceptions=True)

    # First iteration fired at 08:00 WIB; second iteration deduplicated because same date
    assert len(dispatched_dates) == 1
    assert dispatched_dates[0] == simulated_now.date()


@pytest.mark.asyncio
async def test_dispatch_daily_bill_reminders_handles_send_error(linked_user):
    """Failed HTTP call to Telegram logs warning and does not crash notifier."""
    db = TestingSessionLocal()
    today = date.today()
    vault = Vault(
        user_id=linked_user.id,
        name="Listrik PLN",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("500000.00"),
        allocated_amount=Decimal("200000.00"),
        target_date=today + timedelta(days=1),
    )
    db.add(vault)
    db.commit()
    db.close()

    mock_post = AsyncMock(side_effect=Exception("Telegram API network timeout"))

    with patch("httpx.AsyncClient.post", mock_post):
        count = await dispatch_daily_bill_reminders(
            today=today,
            session_factory=TestingSessionLocal,
            bot_token="test_bot_token_123",
        )
        assert count == 0


@pytest.mark.asyncio
async def test_dispatch_daily_bill_reminders_non_2xx_raises_and_logs_warning(linked_user):
    """Telegram non-2xx status code triggers res.raise_for_status() and does not increment dispatched count."""
    import httpx

    db = TestingSessionLocal()
    today = date.today()
    vault = Vault(
        user_id=linked_user.id,
        name="Listrik PLN",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("500000.00"),
        allocated_amount=Decimal("200000.00"),
        target_date=today + timedelta(days=1),
    )
    db.add(vault)
    db.commit()
    db.close()

    mock_response = MagicMock()
    req = httpx.Request("POST", "https://api.telegram.org/bot123/sendMessage")
    mock_response.raise_for_status.side_effect = httpx.HTTPStatusError(
        message="403 Forbidden",
        request=req,
        response=httpx.Response(status_code=403, request=req),
    )
    mock_post = AsyncMock(return_value=mock_response)

    with patch("httpx.AsyncClient.post", mock_post):
        count = await dispatch_daily_bill_reminders(
            today=today,
            session_factory=TestingSessionLocal,
            bot_token="test_bot_token_123",
        )
        assert count == 0
        assert mock_response.raise_for_status.call_count == 1


@pytest.mark.asyncio
async def test_scheduled_bills_notifier_tick_during_hour_8_drift():
    """scheduled_bills_notifier triggers during 08:xx hour (e.g. 08:35 due to clock drift) and deduplicates."""
    from datetime import datetime, timezone
    from rezekify.gateway.telegram_bot import scheduled_bills_notifier

    wib_tz = timezone(timedelta(hours=7))
    simulated_now_1 = datetime(2026, 10, 13, 8, 35, 12, tzinfo=wib_tz)
    simulated_now_2 = datetime(2026, 10, 13, 8, 36, 12, tzinfo=wib_tz)

    dispatched_dates = []

    async def fake_dispatch(today, session_factory=None, bot_token=None):
        dispatched_dates.append(today)
        return 1

    sleep_call_count = 0

    async def fake_sleep(seconds):
        nonlocal sleep_call_count
        sleep_call_count += 1
        if sleep_call_count >= 2:
            raise asyncio.CancelledError()

    with patch("rezekify.gateway.telegram_bot.dispatch_daily_bill_reminders", side_effect=fake_dispatch):
        with patch("rezekify.gateway.telegram_bot.asyncio.sleep", side_effect=fake_sleep):
            with patch("rezekify.gateway.telegram_bot.datetime") as mock_datetime:
                mock_datetime.now.side_effect = [simulated_now_1, simulated_now_2]
                mock_datetime.side_effect_fallback = lambda *args, **kwargs: datetime(*args, **kwargs)

                task = asyncio.create_task(
                    scheduled_bills_notifier(
                        session_factory=TestingSessionLocal,
                        bot_token="test_token",
                        sleep_interval=0.01,
                    )
                )
                await asyncio.gather(task, return_exceptions=True)

    # Triggered once at 08:35; second iteration at 08:36 deduplicated because same date
    assert len(dispatched_dates) == 1
    assert dispatched_dates[0] == simulated_now_1.date()


def test_escape_markdown():
    """escape_markdown properly escapes Markdown v1 special characters _, *, [, ], `."""
    raw = "User_Name *bold* [link] `code`"
    escaped = escape_markdown(raw)
    assert escaped == r"User\_Name \*bold\* \[link\] \`code\`"
    assert escape_markdown("") == ""
    assert escape_markdown(None) == ""


def test_format_upcoming_bills_message_escapes_markdown():
    """format_upcoming_bills_message escapes vault names containing Markdown special characters."""
    class MockBill:
        days_until_due = 3
        target_date = date(2026, 10, 20)
        name = "Tagihan_IndiHome* [Sept] `auto`"
        allocated_amount = Decimal("100000.00")
        target_amount = Decimal("300000.00")

    res = format_upcoming_bills_message([MockBill()])
    assert r"Tagihan\_IndiHome\* \[Sept\] \`auto\`" in res


@pytest.mark.asyncio
async def test_dispatch_daily_bill_reminders_escapes_markdown(linked_user):
    """dispatch_daily_bill_reminders escapes user full_name and bill names."""
    db = TestingSessionLocal()
    # Update linked_user name to contain special characters
    user = db.query(User).filter_by(id=linked_user.id).first()
    user.full_name = "Danang_Sutanto* [VIP]"
    today = date.today()
    vault = Vault(
        user_id=user.id,
        name="Cicilan_KPR* [BCA] `ok`",
        vault_type=VaultType.FIXED_BILL,
        target_amount=Decimal("3500000.00"),
        allocated_amount=Decimal("1000000.00"),
        target_date=today + timedelta(days=2),
    )
    db.add(vault)
    db.commit()
    db.close()

    mock_response = MagicMock()
    mock_response.raise_for_status.return_value = None
    mock_post = AsyncMock(return_value=mock_response)

    with patch("httpx.AsyncClient.post", mock_post):
        count = await dispatch_daily_bill_reminders(
            today=today,
            session_factory=TestingSessionLocal,
            bot_token="test_bot_token_123",
        )
        assert count == 1
        call_kwargs = mock_post.await_args.kwargs
        text = call_kwargs["json"]["text"]
        assert r"Danang\_Sutanto\* \[VIP\]" in text
        assert r"Cicilan\_KPR\* \[BCA\] \`ok\`" in text


@pytest.mark.asyncio
async def test_scheduled_bills_notifier_skips_when_pg_advisory_lock_denied():
    """scheduled_bills_notifier closes temp Session, checks AUTOCOMMIT conn, and skips dispatch if lock denied."""
    from datetime import datetime, timezone
    from rezekify.gateway.telegram_bot import scheduled_bills_notifier

    wib_tz = timezone(timedelta(hours=7))
    simulated_now = datetime(2026, 10, 13, 8, 0, 0, tzinfo=wib_tz)

    call_order = []
    mock_conn = MagicMock()
    mock_conn.dialect.name = "postgresql"
    mock_conn.execute.return_value.scalar.return_value = False
    mock_conn.close.side_effect = lambda: call_order.append("conn_close")

    mock_raw_conn = MagicMock()
    mock_raw_conn.execution_options.side_effect = lambda **kw: (call_order.append("exec_opts"), mock_conn)[1]

    mock_db = MagicMock()
    mock_db.get_bind.return_value.dialect.name = "postgresql"
    mock_db.get_bind.return_value.engine.connect.return_value = mock_raw_conn
    mock_db.close.side_effect = lambda: call_order.append("db_close")
    mock_factory = MagicMock(return_value=mock_db)

    sleep_call_count = 0

    async def fake_sleep(seconds):
        nonlocal sleep_call_count
        sleep_call_count += 1
        if sleep_call_count >= 2:
            raise asyncio.CancelledError()

    mock_dispatch = AsyncMock(return_value=1)
    with patch("rezekify.gateway.telegram_bot.dispatch_daily_bill_reminders", mock_dispatch):
        with patch("rezekify.gateway.telegram_bot.asyncio.sleep", side_effect=fake_sleep):
            with patch("rezekify.gateway.telegram_bot.datetime") as mock_datetime:
                mock_datetime.now.return_value = simulated_now
                task = asyncio.create_task(
                    scheduled_bills_notifier(
                        session_factory=mock_factory,
                        bot_token="test_token",
                        sleep_interval=0.01,
                    )
                )
                await asyncio.gather(task, return_exceptions=True)

    assert mock_dispatch.await_count == 0
    assert mock_db.close.call_count == 1
    assert mock_db.execute.call_count == 0
    assert call_order.index("db_close") < call_order.index("exec_opts")
    mock_raw_conn.execution_options.assert_called_once_with(isolation_level="AUTOCOMMIT")
    assert mock_conn.execute.call_count == 1
    assert "pg_try_advisory_lock" in str(mock_conn.execute.call_args.args[0])
    assert mock_conn.close.call_count == 1


@pytest.mark.asyncio
async def test_scheduled_bills_notifier_dispatches_with_pg_advisory_lock_and_closes_leader():
    """scheduled_bills_notifier acquires AUTOCOMMIT lock, dispatches once, unlocks and closes conn on exit."""
    from datetime import datetime, timezone
    from rezekify.gateway.telegram_bot import scheduled_bills_notifier

    wib_tz = timezone(timedelta(hours=7))
    simulated_now = datetime(2026, 10, 13, 8, 0, 0, tzinfo=wib_tz)

    mock_conn = MagicMock()
    mock_conn.dialect.name = "postgresql"
    mock_conn.execute.return_value.scalar.return_value = True

    mock_raw_conn = MagicMock()
    mock_raw_conn.execution_options.return_value = mock_conn

    mock_db = MagicMock()
    mock_db.get_bind.return_value.dialect.name = "postgresql"
    mock_db.get_bind.return_value.engine.connect.return_value = mock_raw_conn
    mock_factory = MagicMock(return_value=mock_db)

    sleep_call_count = 0

    async def fake_sleep(seconds):
        nonlocal sleep_call_count
        sleep_call_count += 1
        if sleep_call_count >= 3:
            raise asyncio.CancelledError()

    mock_dispatch = AsyncMock(return_value=1)
    with patch("rezekify.gateway.telegram_bot.dispatch_daily_bill_reminders", mock_dispatch):
        with patch("rezekify.gateway.telegram_bot.asyncio.sleep", side_effect=fake_sleep):
            with patch("rezekify.gateway.telegram_bot.datetime") as mock_datetime:
                mock_datetime.now.return_value = simulated_now
                task = asyncio.create_task(
                    scheduled_bills_notifier(
                        session_factory=mock_factory,
                        bot_token="test_token",
                        sleep_interval=0.01,
                    )
                )
                await asyncio.gather(task, return_exceptions=True)

    assert mock_dispatch.await_count == 1
    assert mock_db.close.call_count == 1
    assert mock_db.execute.call_count == 0
    mock_raw_conn.execution_options.assert_called_once_with(isolation_level="AUTOCOMMIT")
    executed_sqls = [str(call.args[0]) for call in mock_conn.execute.call_args_list]
    assert any("pg_try_advisory_lock" in sql for sql in executed_sqls)
    assert any("SELECT 1" in sql for sql in executed_sqls)
    assert any("pg_advisory_unlock" in sql for sql in executed_sqls)
    assert mock_conn.close.call_count == 1


@pytest.mark.asyncio
async def test_scheduled_bills_notifier_drops_broken_leader_and_reacquires():
    """Broken PostgreSQL AUTOCOMMIT connection closes on SELECT 1 error and reacquires on next tick."""
    from datetime import datetime, timezone
    from rezekify.gateway.telegram_bot import scheduled_bills_notifier

    wib_tz = timezone(timedelta(hours=7))
    simulated_now = datetime(2026, 10, 13, 8, 0, 0, tzinfo=wib_tz)

    broken_conn = MagicMock()
    broken_conn.dialect.name = "postgresql"
    lock_ok = MagicMock()
    lock_ok.scalar.return_value = True
    broken_conn.execute.side_effect = [lock_ok, RuntimeError("connection dropped")]

    broken_raw_conn = MagicMock()
    broken_raw_conn.execution_options.return_value = broken_conn

    broken_db = MagicMock()
    broken_db.get_bind.return_value.dialect.name = "postgresql"
    broken_db.get_bind.return_value.engine.connect.return_value = broken_raw_conn

    fresh_conn = MagicMock()
    fresh_conn.dialect.name = "postgresql"
    fresh_conn.execute.return_value.scalar.return_value = True

    fresh_raw_conn = MagicMock()
    fresh_raw_conn.execution_options.return_value = fresh_conn

    fresh_db = MagicMock()
    fresh_db.get_bind.return_value.dialect.name = "postgresql"
    fresh_db.get_bind.return_value.engine.connect.return_value = fresh_raw_conn

    mock_factory = MagicMock(side_effect=[broken_db, fresh_db])

    sleep_call_count = 0

    async def fake_sleep(seconds):
        nonlocal sleep_call_count
        sleep_call_count += 1
        if sleep_call_count >= 4:
            raise asyncio.CancelledError()

    mock_dispatch = AsyncMock(return_value=1)
    with patch("rezekify.gateway.telegram_bot.dispatch_daily_bill_reminders", mock_dispatch):
        with patch("rezekify.gateway.telegram_bot.asyncio.sleep", side_effect=fake_sleep):
            with patch("rezekify.gateway.telegram_bot.datetime") as mock_datetime:
                mock_datetime.now.return_value = simulated_now
                task = asyncio.create_task(
                    scheduled_bills_notifier(
                        session_factory=mock_factory,
                        bot_token="test_token",
                        sleep_interval=0.01,
                    )
                )
                await asyncio.gather(task, return_exceptions=True)

    assert mock_factory.call_count == 2
    assert broken_db.close.call_count == 1
    assert broken_db.execute.call_count == 0
    assert broken_conn.close.call_count == 1
    assert fresh_db.close.call_count == 1
    assert fresh_db.execute.call_count == 0
    assert fresh_conn.close.call_count == 1
    broken_raw_conn.execution_options.assert_called_once_with(isolation_level="AUTOCOMMIT")
    fresh_raw_conn.execution_options.assert_called_once_with(isolation_level="AUTOCOMMIT")
    assert any("pg_advisory_unlock" in str(c.args[0]) for c in fresh_conn.execute.call_args_list)
    assert mock_dispatch.await_count == 1


def test_scheduler_leader_autocommit_vs_session_transaction_state():
    """Real SQLAlchemy Session enters transaction after SELECT 1 while AUTOCOMMIT connection stays non-transactional at DBAPI."""
    from rezekify.gateway.telegram_bot import (
        _check_leader_connection,
        _release_scheduler_leader,
        _try_acquire_scheduler_leader,
    )

    session_engine = create_engine("sqlite:///:memory:")
    session = Session(bind=session_engine, autocommit=False)
    try:
        assert session.execute(text("SELECT 1")).scalar() == 1
        assert session.in_transaction() is True
        session.execute(text("CREATE TABLE tmp_tx_check (id INTEGER)"))
        session.execute(text("INSERT INTO tmp_tx_check VALUES (1)"))
        assert session.connection().connection.dbapi_connection.in_transaction is True

        # Non-PostgreSQL dialects preserve Session passthrough and close cleanly on release
        leader = _try_acquire_scheduler_leader(lambda: session)
        assert leader is session
        assert _check_leader_connection(leader) is session
        _release_scheduler_leader(leader)
        assert session.in_transaction() is False
    finally:
        session.close()
        session_engine.dispose()

    autocommit_engine = create_engine("sqlite:///:memory:")
    conn = autocommit_engine.connect().execution_options(isolation_level="AUTOCOMMIT")
    try:
        assert conn.execute(text("SELECT 1")).scalar() == 1
        assert conn.get_execution_options()["isolation_level"] == "AUTOCOMMIT"
        # SQLAlchemy 2.0 wraps Connection in a logical RootTransaction, while DBAPI stays non-transactional
        assert conn.connection.dbapi_connection.isolation_level is None
        assert conn.connection.dbapi_connection.in_transaction is False
        conn.execute(text("CREATE TABLE tmp_tx_check (id INTEGER)"))
        conn.execute(text("INSERT INTO tmp_tx_check VALUES (1)"))
        assert conn.connection.dbapi_connection.in_transaction is False
    finally:
        conn.close()
        autocommit_engine.dispose()





