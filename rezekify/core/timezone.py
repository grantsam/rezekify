"""Application-timezone helpers.

All user-facing day boundaries (today, cycle windows, daily buckets) must be
computed in the app timezone (Asia/Jakarta), never the server process timezone.
Stored transaction timestamps are aware UTC; on SQLite the dialect serializes
them as UTC wall-time strings, so naive datetimes are treated as UTC.
"""

from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from rezekify.core.config import settings

DEFAULT_APP_TIMEZONE = "Asia/Jakarta"


def get_app_tz() -> ZoneInfo:
    """Returns the configured application timezone (ZoneInfo caches instances internally)."""
    return ZoneInfo(getattr(settings, "app_timezone", None) or DEFAULT_APP_TIMEZONE)


def app_now() -> datetime:
    """Current aware datetime in the app timezone."""
    return datetime.now(get_app_tz())


def app_today() -> date:
    """Today's calendar date in the app timezone."""
    return app_now().date()


def app_day_bounds_utc(d: date) -> tuple[datetime, datetime]:
    """[start, end) of local day ``d`` as aware UTC datetimes (end exclusive)."""
    tz = get_app_tz()
    start_local = datetime.combine(d, time.min, tzinfo=tz)
    end_local = datetime.combine(d + timedelta(days=1), time.min, tzinfo=tz)
    return start_local.astimezone(timezone.utc), end_local.astimezone(timezone.utc)


def app_day_start_utc(d: date) -> datetime:
    """Start (00:00 local) of day ``d`` as an aware UTC datetime."""
    return app_day_bounds_utc(d)[0]


def to_app_date(dt: datetime) -> date:
    """Converts a stored timestamp to the app-local calendar date.

    Naive datetimes (SQLite path) are assumed to be UTC wall time.
    """
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(get_app_tz()).date()
