"""Shared AI daily quota, global cap, pause switch, and cross-channel burst rate limiter."""

from dataclasses import dataclass
from datetime import date
from typing import Any, Optional, cast
from uuid import UUID

from sqlalchemy import update
from sqlalchemy.engine import CursorResult
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from rezekify.core.rate_limit import RateLimiter
from rezekify.core.timezone import app_today
from rezekify.db.models import (
    AIProvider,
    PlatformAIConfig,
    PlatformDailyAIUsage,
    User,
    UserDailyAIUsage,
    UserSettings,
    utc_now,
)

# ponytail: in-memory sliding-window burst limiter; upgrade to Redis-backed limiter on multi-replica scale.
_ai_burst_limiter = RateLimiter(max_requests=10, window_seconds=60)

_PAUSED_MESSAGE = (
    "Layanan AI bersama Rezekify sedang dijeda sementara oleh pengelola untuk pemeliharaan. "
    "Data keuangan Anda tetap aman dan pencatatan manual tetap berjalan normal. "
    "Silakan coba lagi beberapa saat atau gunakan Kunci API Pribadi (BYOK) di menu Pengaturan."
)
_GLOBAL_CAP_MESSAGE = (
    "Kapasitas harian layanan AI bersama Rezekify hari ini telah mencapai batas maksimal. "
    "Data keuangan Anda tetap aman dan tidak ada perubahan yang disimpan. "
    "Silakan coba kembali besok setelah reset pukul 00:00 WIB atau gunakan Kunci API Pribadi (BYOK) di Pengaturan."
)
_USER_QUOTA_MESSAGE = (
    "Kuota harian penggunaan AI bersama Anda untuk hari ini telah habis. "
    "Data keuangan Anda tetap aman dan pencatatan manual atau perintah cepat tetap tersedia. "
    "Kuota akan direset otomatis pukul 00:00 WIB, atau gunakan Kunci API Pribadi (BYOK) di menu Pengaturan."
)


@dataclass(frozen=True)
class SharedQuotaStatus:
    """Computed daily Shared AI quota summary for a user on the current WIB date."""

    daily_limit: int
    used_today: int
    bonus_today: int
    remaining_today: int
    is_paused: bool
    is_global_cap_reached: bool


def get_or_create_platform_config(db: Session) -> PlatformAIConfig:
    """Returns the singleton PlatformAIConfig (id=1), creating defaults if absent."""
    cfg = db.query(PlatformAIConfig).filter(PlatformAIConfig.id == 1).first()
    if cfg is not None:
        return cfg
    cfg = PlatformAIConfig(id=1)
    try:
        with db.begin_nested():
            db.add(cfg)
            db.flush()
        db.commit()
    except IntegrityError:
        db.rollback()
        cfg = db.query(PlatformAIConfig).filter(PlatformAIConfig.id == 1).first()
        if cfg is None:
            raise
    db.refresh(cfg)
    return cfg


def is_user_using_byok(db: Session, user_id: UUID) -> bool:
    """Returns True when the user has custom BYOK AI enabled."""
    rec = db.query(UserSettings).filter(UserSettings.user_id == user_id).first()
    return bool(rec and rec.is_custom_ai_enabled and rec.ai_provider == AIProvider.CUSTOM)


def _ensure_daily_usage_rows(db: Session, user_id: UUID, usage_date: date) -> None:
    """Ensures today's UserDailyAIUsage and PlatformDailyAIUsage rows exist safely."""
    has_platform = (
        db.query(PlatformDailyAIUsage.usage_date)
        .filter(PlatformDailyAIUsage.usage_date == usage_date)
        .first()
        is not None
    )
    if not has_platform:
        try:
            with db.begin_nested():
                db.add(PlatformDailyAIUsage(usage_date=usage_date))
                db.flush()
        except IntegrityError:
            pass

    has_user = (
        db.query(UserDailyAIUsage.id)
        .filter(
            UserDailyAIUsage.user_id == user_id,
            UserDailyAIUsage.usage_date == usage_date,
        )
        .first()
        is not None
    )
    if not has_user:
        try:
            with db.begin_nested():
                db.add(UserDailyAIUsage(user_id=user_id, usage_date=usage_date))
                db.flush()
        except IntegrityError:
            pass

    db.commit()


def get_user_shared_quota_status(db: Session, user: User) -> SharedQuotaStatus:
    """Computes the user's current WIB daily Shared AI quota status."""
    cfg = get_or_create_platform_config(db)
    today = app_today()
    user_usage = (
        db.query(UserDailyAIUsage)
        .filter(
            UserDailyAIUsage.user_id == user.id,
            UserDailyAIUsage.usage_date == today,
        )
        .first()
    )
    platform_usage = (
        db.query(PlatformDailyAIUsage)
        .filter(PlatformDailyAIUsage.usage_date == today)
        .first()
    )
    daily_limit = (
        user.custom_daily_ai_limit
        if user.custom_daily_ai_limit is not None
        else cfg.user_daily_shared_quota
    )
    used_today = int(user_usage.request_count) if user_usage else 0
    bonus_today = int(user_usage.bonus_quota) if user_usage else 0
    remaining_today = max(0, (daily_limit + bonus_today) - used_today)
    global_used = int(platform_usage.request_count) if platform_usage else 0
    is_global_cap_reached = (
        cfg.global_daily_shared_cap > 0 and global_used >= cfg.global_daily_shared_cap
    )
    return SharedQuotaStatus(
        daily_limit=daily_limit,
        used_today=used_today,
        bonus_today=bonus_today,
        remaining_today=remaining_today,
        is_paused=bool(cfg.is_shared_ai_paused),
        is_global_cap_reached=is_global_cap_reached,
    )


def check_burst_rate_limit(
    user_id: UUID,
    is_media: bool,
    is_byok: bool,
    config: PlatformAIConfig,
) -> int:
    """Enforces cross-channel sliding-window burst rate limit; returns 0 or retry_after seconds."""
    if is_byok:
        kind, limit = "byok", config.burst_byok_per_minute
    elif is_media:
        kind, limit = "media", config.burst_media_per_minute
    else:
        kind, limit = "chat", config.burst_chat_per_minute
    return _ai_burst_limiter.check_key(f"{user_id}:{kind}", max_requests=limit)


def format_burst_limit_message(retry_after: int, is_media: bool) -> str:
    """Formats a 3-part Indonesian rate-limit message for Web and Telegram."""
    target = "media" if is_media else "pesan"
    return (
        "Permintaan AI terlalu cepat sehingga batas sementara telah tercapai. "
        "Pembatasan ini menjaga kestabilan layanan agar data keuangan Anda tetap diproses dengan aman. "
        f"Silakan tunggu {retry_after} detik sebelum mengirim {target} berikutnya."
    )


def _increment_counter(db: Session, user_id: UUID, column_name: str) -> None:
    """Atomically increments a safety metric column on user and platform daily usage rows."""
    today = app_today()
    _ensure_daily_usage_rows(db, user_id, today)
    now = utc_now()
    db.execute(
        update(UserDailyAIUsage)
        .where(
            UserDailyAIUsage.user_id == user_id,
            UserDailyAIUsage.usage_date == today,
        )
        .values({column_name: getattr(UserDailyAIUsage, column_name) + 1, "updated_at": now})
    )
    db.execute(
        update(PlatformDailyAIUsage)
        .where(PlatformDailyAIUsage.usage_date == today)
        .values({column_name: getattr(PlatformDailyAIUsage, column_name) + 1, "updated_at": now})
    )
    db.commit()
    db.expire_all()


def record_guardrail_block(db: Session, user_id: UUID) -> None:
    """Increments guardrail_blocked_count on today's WIB user and platform usage rows."""
    _increment_counter(db, user_id, "guardrail_blocked_count")


def record_rate_limit_hit(db: Session, user_id: UUID) -> None:
    """Increments rate_limited_count on today's WIB user and platform usage rows."""
    _increment_counter(db, user_id, "rate_limited_count")


def reserve_shared_quota(
    db: Session,
    user: User,
    config: PlatformAIConfig,
) -> tuple[bool, Optional[str], int]:
    """Atomically reserves 1 Shared AI daily quota unit for ``user`` and platform global cap."""
    if config.is_shared_ai_paused:
        return False, _PAUSED_MESSAGE, 503

    today = app_today()
    _ensure_daily_usage_rows(db, user.id, today)
    now = utc_now()

    global_stmt = update(PlatformDailyAIUsage).where(PlatformDailyAIUsage.usage_date == today)
    if config.global_daily_shared_cap > 0:
        global_stmt = global_stmt.where(
            PlatformDailyAIUsage.request_count < config.global_daily_shared_cap
        )
    res_global = cast(
        CursorResult[Any],
        db.execute(
            global_stmt.values(request_count=PlatformDailyAIUsage.request_count + 1, updated_at=now)
        ),
    )
    if res_global.rowcount == 0:
        db.rollback()
        record_rate_limit_hit(db, user.id)
        return False, _GLOBAL_CAP_MESSAGE, 429

    effective_limit = (
        user.custom_daily_ai_limit
        if user.custom_daily_ai_limit is not None
        else config.user_daily_shared_quota
    )
    res_user = cast(
        CursorResult[Any],
        db.execute(
            update(UserDailyAIUsage)
            .where(
                UserDailyAIUsage.user_id == user.id,
                UserDailyAIUsage.usage_date == today,
                UserDailyAIUsage.request_count < (effective_limit + UserDailyAIUsage.bonus_quota),
            )
            .values(request_count=UserDailyAIUsage.request_count + 1, updated_at=now)
        ),
    )
    if res_user.rowcount == 0:
        db.rollback()
        record_rate_limit_hit(db, user.id)
        return False, _USER_QUOTA_MESSAGE, 429

    db.commit()
    db.expire_all()
    return True, None, 200


def refund_shared_quota(db: Session, user_id: UUID) -> None:
    """Refunds 1 Shared AI quota unit when all providers fail before producing an answer."""
    today = app_today()
    now = utc_now()
    db.execute(
        update(UserDailyAIUsage)
        .where(
            UserDailyAIUsage.user_id == user_id,
            UserDailyAIUsage.usage_date == today,
            UserDailyAIUsage.request_count > 0,
        )
        .values(request_count=UserDailyAIUsage.request_count - 1, updated_at=now)
    )
    db.execute(
        update(PlatformDailyAIUsage)
        .where(
            PlatformDailyAIUsage.usage_date == today,
            PlatformDailyAIUsage.request_count > 0,
        )
        .values(request_count=PlatformDailyAIUsage.request_count - 1, updated_at=now)
    )
    db.commit()
    db.expire_all()
