"""Timezone-correctness tests: all day boundaries must follow Asia/Jakarta (WIB)."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from rezekify.core.timezone import (
    app_day_bounds_utc,
    app_day_start_utc,
    app_today,
    get_app_tz,
    to_app_date,
)
from rezekify.db.models import Account, AccountType
from rezekify.services.faceted_query import FacetedQueryEngine, FacetedQueryParams
from rezekify.services.ledger import LedgerService
from rezekify.services.runway import RunwayService

WIB = get_app_tz()


def _utc(y: int, m: int, d: int, hh: int, mm: int) -> datetime:
    """Builds an aware-UTC timestamp from WIB wall-clock components."""
    return datetime(y, m, d, hh, mm, tzinfo=WIB).astimezone(timezone.utc)


def _add_cash(db_session, sample_user, balance: Decimal = Decimal("1000000.00")) -> Account:
    acc = Account(
        user_id=sample_user.id,
        name="Kas",
        account_type=AccountType.CASH,
        current_balance=balance,
    )
    db_session.add(acc)
    db_session.commit()
    return acc


def test_timezone_util_day_bounds_and_conversion():
    # 00:00 WIB == 17:00 UTC of the previous day
    start_utc, end_utc = app_day_bounds_utc(date(2026, 10, 25))
    assert start_utc == datetime(2026, 10, 24, 17, 0, tzinfo=timezone.utc)
    assert end_utc == datetime(2026, 10, 25, 17, 0, tzinfo=timezone.utc)

    # A timestamp at 23:30 WIB belongs to the WIB date, not the UTC date
    late_evening_utc = _utc(2026, 10, 25, 23, 30)  # == 16:30 UTC same UTC day
    assert to_app_date(late_evening_utc) == date(2026, 10, 25)

    # A timestamp just after WIB midnight belongs to the new WIB day
    after_midnight_utc = _utc(2026, 10, 26, 0, 30)  # == 17:30 UTC Oct 25
    assert to_app_date(after_midnight_utc) == date(2026, 10, 26)

    # Naive datetimes (SQLite path) are treated as UTC wall time
    naive = datetime(2026, 10, 25, 17, 30)  # 00:30 WIB Oct 26
    assert to_app_date(naive) == date(2026, 10, 26)


def test_today_spent_follows_wib_day_boundary(db_session, sample_user):
    """An expense logged after WIB midnight counts as 'today', not the previous UTC day."""
    acc = _add_cash(db_session, sample_user)
    today_wib = app_today()

    ledger = LedgerService(db_session)
    # 00:30 WIB today == 17:30 UTC of the previous calendar day
    ledger.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("20000.00"),
        description="Malam minggu pora",
        transaction_date=datetime.combine(
            today_wib, datetime.min.time(), tzinfo=WIB
        ).astimezone(timezone.utc)
        + timedelta(minutes=30),
    )

    report = RunwayService(db_session).calculate_runway(
        user_id=sample_user.id, today=today_wib
    )
    assert report.today_spent == Decimal("20000.00")


def test_yesterday_evening_expense_not_counted_as_today(db_session, sample_user):
    """An expense at 23:30 WIB yesterday must not leak into today's spent."""
    acc = _add_cash(db_session, sample_user)
    today_wib = app_today()
    yesterday_evening_utc = app_day_start_utc(today_wib) - timedelta(minutes=30)

    ledger = LedgerService(db_session)
    ledger.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("30000.00"),
        description="Makan malam kemarin",
        transaction_date=yesterday_evening_utc,
    )

    report = RunwayService(db_session).calculate_runway(
        user_id=sample_user.id, today=today_wib
    )
    assert report.today_spent == Decimal("0.00")


def test_daily_breakdown_buckets_by_wib_date(db_session, sample_user):
    """Daily buckets group expenses by WIB calendar date, not UTC date."""
    acc = _add_cash(db_session, sample_user)
    today_wib = app_today()

    ledger = LedgerService(db_session)
    # Late-evening WIB expense whose UTC date is the *previous* day for the
    # first 7 hours; and an early-morning WIB expense whose UTC date is the
    # same calendar day.
    ledger.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("25000.00"),
        description="Jajan malam",
        transaction_date=app_day_start_utc(today_wib) - timedelta(minutes=30),
    )
    ledger.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("15000.00"),
        description="Sarapan",
        transaction_date=app_day_start_utc(today_wib) + timedelta(minutes=90),
    )

    report = RunwayService(db_session).get_daily_spending_breakdown(
        user_id=sample_user.id, days=7, today=today_wib
    )
    today_item = next(i for i in report.items if i.date == today_wib)
    yesterday_item = next(i for i in report.items if i.date == today_wib - timedelta(days=1))

    # Sarapan (today 01:30 WIB) lands on today; jajan malam (23:30 WIB yesterday) on yesterday
    assert today_item.amount == Decimal("15000.00")
    assert yesterday_item.amount == Decimal("25000.00")
    assert report.total_spent_in_period == Decimal("40000.00")


def test_cashflow_cycle_window_is_wib_inclusive(db_session, sample_user):
    """A transaction at 00:30 WIB on the cycle start date is included in the cycle."""
    sample_user.monthly_cycle_day = app_today().day
    db_session.commit()
    acc = _add_cash(db_session, sample_user)

    ledger = LedgerService(db_session)
    # Income at 00:30 WIB on cycle-start day (UTC timestamp is the previous day)
    cycle_start_income_utc = app_day_start_utc(app_today()) + timedelta(minutes=30)
    ledger.record_income(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("1000000.00"),
        description="Gajian tengah malam",
        transaction_date=cycle_start_income_utc,
    )
    ledger.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("100000.00"),
        description="Sarapan",
        transaction_date=app_day_start_utc(app_today()) + timedelta(minutes=60),
    )

    report = RunwayService(db_session).get_cashflow_summary(
        user_id=sample_user.id, today=app_today()
    )
    assert report.total_income == Decimal("1000000.00")
    assert report.total_expense == Decimal("100000.00")
    assert report.net_cashflow == Decimal("900000.00")


def test_faceted_query_window_follows_wib_day(db_session, sample_user):
    """Faceted engine's default day boundary includes a just-after-WIB-midnight transaction."""
    acc = _add_cash(db_session, sample_user)
    ledger = LedgerService(db_session)
    ledger.record_expense(
        user_id=sample_user.id,
        account_id=acc.id,
        category_id=None,
        amount=Decimal("12000.00"),
        description="Kopi dini hari",
        transaction_date=app_day_start_utc(app_today()) + timedelta(minutes=30),
    )

    engine = FacetedQueryEngine(db_session)
    res = engine.execute(
        sample_user.id,
        FacetedQueryParams(flow_type="EXPENSE", group_by="none"),
    )
    assert res.summary["total_amount"] == Decimal("12000.00")
