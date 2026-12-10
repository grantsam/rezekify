"""Tests for Fase 3: Shared AI daily quota, global cap, pause switch, BYOK bypass, refund, and cross-channel burst rate limits."""

from datetime import timedelta
from decimal import Decimal
import io
import json
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient
from PIL import Image
import pytest

from rezekify.agent.orchestrator import AgentOrchestrator
from rezekify.api.deps import get_current_user, get_db
from rezekify.api.main import app
from rezekify.core.crypto import encrypt_key
from rezekify.core.rate_limit import RateLimiter
from rezekify.core.timezone import app_today
from rezekify.db.models import (
    AIProtocol,
    AIProvider,
    Account,
    AccountType,
    PlatformAIConfig,
    PlatformDailyAIUsage,
    SharedAIKey,
    SharedAIModel,
    SharedAIProtocol,
    SharedAIProvider,
    User,
    UserDailyAIUsage,
    UserSettings,
)
from rezekify.gateway.telegram_bot import TelegramGateway
from rezekify.services.ai_quota import (
    check_burst_rate_limit,
    get_or_create_platform_config,
    get_user_shared_quota_status,
    refund_shared_quota,
    reserve_shared_quota,
)


@pytest.fixture
def api_client(db_session):
    def _get_db():
        yield db_session

    old_db = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = _get_db
    try:
        yield TestClient(app)
    finally:
        if old_db is not None:
            app.dependency_overrides[get_db] = old_db
        else:
            app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(get_current_user, None)


def _create_user(
    db_session,
    *,
    email: str = "quota_user@rezekify.id",
    telegram_chat_id: int | None = None,
    custom_daily_ai_limit: int | None = None,
) -> User:
    user = User(
        email=email,
        password_hash="hashed_pw",
        full_name="Pengguna Kuota",
        telegram_chat_id=telegram_chat_id,
        custom_daily_ai_limit=custom_daily_ai_limit,
    )
    db_session.add(user)
    db_session.flush()
    db_session.add(
        Account(
            user_id=user.id,
            name="BCA",
            account_type=AccountType.BANK,
            current_balance=Decimal("1000000.00"),
        )
    )
    db_session.commit()
    db_session.refresh(user)
    return user


def _enable_byok_user(db_session, user: User) -> None:
    profile_id = "byok-prof-1"
    key_id = "byok-key-1"
    profiles = [
        {
            "id": profile_id,
            "name": "OpenAI Pribadi",
            "protocol": "OPENAI",
            "base_url": "https://api.openai.com/v1",
            "models": ["gpt-4o-mini"],
            "active_key_id": key_id,
            "keys": [
                {
                    "id": key_id,
                    "label": "Utama",
                    "encrypted_key": encrypt_key("sk-byok-user-secret-123456"),
                    "key_hint": "...3456",
                }
            ],
        }
    ]
    rec = UserSettings(
        user_id=user.id,
        ai_provider=AIProvider.CUSTOM,
        ai_protocol=AIProtocol.OPENAI,
        ai_base_url="https://api.openai.com/v1",
        ai_model="gpt-4o-mini",
        encrypted_api_key=encrypt_key("sk-byok-user-secret-123456"),
        key_hint="...3456",
        is_custom_ai_enabled=True,
        active_profile_id=profile_id,
        byok_profiles_json=json.dumps(profiles),
    )
    db_session.add(rec)
    db_session.commit()


def _make_test_jpeg() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (2, 2), (255, 255, 255)).save(buf, format="JPEG")
    return buf.getvalue()


def test_platform_config_singleton_auto_creation_defaults(db_session):
    assert db_session.query(PlatformAIConfig).count() == 0

    cfg = get_or_create_platform_config(db_session)
    assert cfg.id == 1
    assert cfg.user_daily_shared_quota == 30
    assert cfg.global_daily_shared_cap == 2000
    assert cfg.burst_chat_per_minute == 10
    assert cfg.burst_media_per_minute == 3
    assert cfg.burst_byok_per_minute == 20
    assert cfg.guardrail_mode == "STRICT_FINANCE"
    assert cfg.is_shared_ai_paused is False

    cfg_again = get_or_create_platform_config(db_session)
    assert cfg_again.id == 1
    assert db_session.query(PlatformAIConfig).count() == 1


def test_atomic_per_user_daily_quota_exhaustion_and_rate_limited_count(api_client, db_session):
    user = _create_user(db_session)
    cfg = get_or_create_platform_config(db_session)
    cfg.user_daily_shared_quota = 2
    cfg.burst_chat_per_minute = 100
    db_session.commit()

    app.dependency_overrides[get_current_user] = lambda: user

    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
        return_value={"reply": "Tercatat Rp 15.000", "transaction_id": None, "transaction": None},
    ):
        r1 = api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli kopi 15rb"})
        r2 = api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli teh 10rb"})
        r3 = api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli roti 12rb"})

    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r3.status_code == 429
    detail = r3.json()["detail"]
    assert "kuota" in detail.lower()
    assert "aman" in detail.lower()
    assert "byok" in detail.lower() or "besok" in detail.lower()

    usage = (
        db_session.query(UserDailyAIUsage)
        .filter_by(user_id=user.id, usage_date=app_today())
        .first()
    )
    assert usage is not None
    assert usage.request_count == 2
    assert usage.rate_limited_count == 1


def test_bonus_quota_wib_date_and_custom_daily_limit_override(db_session):
    user = _create_user(db_session, custom_daily_ai_limit=3)
    cfg = get_or_create_platform_config(db_session)
    cfg.user_daily_shared_quota = 30
    today_wib = app_today()

    usage = UserDailyAIUsage(
        user_id=user.id,
        usage_date=today_wib,
        request_count=0,
        bonus_quota=2,
    )
    # Yesterday usage should not count toward today's WIB bucket
    yesterday_usage = UserDailyAIUsage(
        user_id=user.id,
        usage_date=today_wib - timedelta(days=1),
        request_count=50,
        bonus_quota=0,
    )
    db_session.add_all([usage, yesterday_usage])
    db_session.commit()

    status_before = get_user_shared_quota_status(db_session, user)
    assert status_before.daily_limit == 3
    assert status_before.bonus_today == 2
    assert status_before.used_today == 0
    assert status_before.remaining_today == 5

    for _ in range(5):
        allowed, msg, code = reserve_shared_quota(db_session, user, cfg)
        assert allowed is True
        assert msg is None
        assert code == 200

    allowed_6th, msg_6th, code_6th = reserve_shared_quota(db_session, user, cfg)
    assert allowed_6th is False
    assert code_6th == 429
    assert msg_6th is not None

    status_after = get_user_shared_quota_status(db_session, user)
    assert status_after.used_today == 5
    assert status_after.remaining_today == 0


def test_global_daily_shared_cap_blocks_shared_user_with_429(api_client, db_session):
    user_a = _create_user(db_session, email="user_a@rezekify.id")
    user_b = _create_user(db_session, email="user_b@rezekify.id")
    cfg = get_or_create_platform_config(db_session)
    cfg.global_daily_shared_cap = 2
    cfg.user_daily_shared_quota = 30
    db_session.commit()

    assert reserve_shared_quota(db_session, user_a, cfg)[0] is True
    assert reserve_shared_quota(db_session, user_a, cfg)[0] is True

    app.dependency_overrides[get_current_user] = lambda: user_b
    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
    ) as mock_orch:
        resp = api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli makan 20rb"})

    assert resp.status_code == 429
    assert "harian" in resp.json()["detail"].lower() or "kapasitas" in resp.json()["detail"].lower()
    mock_orch.assert_not_called()

    status_b = get_user_shared_quota_status(db_session, user_b)
    assert status_b.is_global_cap_reached is True


def test_shared_ai_paused_returns_503_with_three_part_message(api_client, db_session):
    user = _create_user(db_session)
    cfg = get_or_create_platform_config(db_session)
    cfg.is_shared_ai_paused = True
    db_session.commit()

    app.dependency_overrides[get_current_user] = lambda: user
    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
    ) as mock_orch:
        resp = api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli makan 25rb"})

    assert resp.status_code == 503
    detail = resp.json()["detail"]
    assert "jeda" in detail.lower() or "pemeliharaan" in detail.lower()
    assert "aman" in detail.lower()
    assert "byok" in detail.lower()
    mock_orch.assert_not_called()


def test_byok_user_bypasses_shared_quota_global_cap_and_pause_but_enforces_burst_byok(
    api_client, db_session
):
    byok_user = _create_user(db_session, email="byok@rezekify.id")
    _enable_byok_user(db_session, byok_user)

    cfg = get_or_create_platform_config(db_session)
    cfg.is_shared_ai_paused = True
    cfg.global_daily_shared_cap = 1
    cfg.user_daily_shared_quota = 1
    cfg.burst_byok_per_minute = 20
    db_session.add(PlatformDailyAIUsage(usage_date=app_today(), request_count=1))
    db_session.commit()

    app.dependency_overrides[get_current_user] = lambda: byok_user

    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
        return_value={"reply": "BYOK ok", "transaction_id": None, "transaction": None},
    ):
        for i in range(20):
            res = api_client.post("/api/v1/dashboard/ai-chat", json={"message": f"beli kopi {i+1}rb"})
            assert res.status_code == 200

        blocked = api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli kopi 25rb"})

    assert blocked.status_code == 429
    assert "Retry-After" in blocked.headers

    # BYOK must not consume Shared quota
    usage = (
        db_session.query(UserDailyAIUsage)
        .filter_by(user_id=byok_user.id, usage_date=app_today())
        .first()
    )
    assert usage is None or usage.request_count == 0


def test_quota_refund_on_shared_error_all_providers_failed_web_and_telegram(
    api_client, db_session
):
    user = _create_user(db_session, email="refund@rezekify.id", telegram_chat_id=900900)
    cfg = get_or_create_platform_config(db_session)
    cfg.burst_chat_per_minute = 50
    prov = SharedAIProvider(
        name="Broken OpenAI",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=1,
        is_enabled=True,
    )
    db_session.add(prov)
    db_session.flush()
    db_session.add(
        SharedAIKey(
            provider_id=prov.id,
            label="k1",
            encrypted_key=encrypt_key("sk-broken-test-key-12345"),
            key_hint="...2345",
            is_enabled=True,
        )
    )
    db_session.add(
        SharedAIModel(
            provider_id=prov.id,
            model_name="gpt-4o-mini",
            display_name="GPT-4o Mini",
            supports_text=True,
            priority=1,
            is_enabled=True,
        )
    )
    db_session.commit()

    app.dependency_overrides[get_current_user] = lambda: user

    with patch(
        "rezekify.agent.runtime.ReActAgent._invoke_shared_candidate_async",
        new_callable=AsyncMock,
        side_effect=RuntimeError("503 upstream down"),
    ):
        web_res = api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli kopi 20rb"})

    assert web_res.status_code == 200
    assert "tidak ada transaksi yang berubah" in web_res.json()["reply"].lower()

    usage_after_web = (
        db_session.query(UserDailyAIUsage)
        .filter_by(user_id=user.id, usage_date=app_today())
        .first()
    )
    platform_after_web = (
        db_session.query(PlatformDailyAIUsage).filter_by(usage_date=app_today()).first()
    )
    assert usage_after_web is not None and usage_after_web.request_count == 0
    assert platform_after_web is not None and platform_after_web.request_count == 0

    # Same refund guarantee on TelegramGateway when all shared providers fail
    gw = TelegramGateway(db_session)
    with patch(
        "rezekify.agent.runtime.ReActAgent._invoke_shared_candidate_sync",
        side_effect=RuntimeError("503 upstream down"),
    ):
        tg_reply = gw.process_text_message(chat_id=900900, text="beli teh 10rb")

    assert "tidak ada transaksi yang berubah" in tg_reply.lower()
    db_session.refresh(usage_after_web)
    db_session.refresh(platform_after_web)
    assert usage_after_web.request_count == 0
    assert platform_after_web.request_count == 0


def test_cross_channel_burst_rate_limit_web_and_telegram_and_slash_bypass(
    api_client, db_session
):
    user = _create_user(db_session, email="cross@rezekify.id", telegram_chat_id=778899)
    cfg = get_or_create_platform_config(db_session)
    cfg.burst_chat_per_minute = 4
    cfg.burst_media_per_minute = 2
    cfg.user_daily_shared_quota = 30
    db_session.commit()

    app.dependency_overrides[get_current_user] = lambda: user
    gw = TelegramGateway(db_session)
    gw.orchestrator.extract_entities = MagicMock(return_value={"action": "query_runway"})

    # 1. Cross-channel text burst: 2 Web + 2 Telegram = 4 -> 5th blocked on Telegram & Web
    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
        return_value={"reply": "Siap", "transaction_id": None, "transaction": None},
    ):
        assert api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli es 10rb"}).status_code == 200
        assert api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli es 12rb"}).status_code == 200

    tg_ok_1 = gw.process_text_message(chat_id=778899, text="beli roti 15rb")
    tg_ok_2 = gw.process_text_message(chat_id=778899, text="beli susu 20rb")
    assert "Status Keuangan Rezekify" in tg_ok_1 or "Siap" in tg_ok_1 or "siap" in tg_ok_1.lower()
    assert "terlalu cepat" not in tg_ok_2.lower()

    tg_limited = gw.process_text_message(chat_id=778899, text="beli kue 5rb")
    assert "terlalu cepat" in tg_limited.lower() or "tunggu" in tg_limited.lower()

    web_limited = api_client.post("/api/v1/dashboard/ai-chat", json={"message": "beli kue 5rb"})
    assert web_limited.status_code == 429

    # Slash commands must bypass LLM quota and burst limit cleanly even when burst/daily limited
    cfg.is_shared_ai_paused = True
    db_session.commit()
    assert "Selamat datang" in gw.process_text_message(chat_id=778899, text="/start")
    assert "Format perintah" in gw.process_text_message(chat_id=778899, text="/link")
    assert "Status Keuangan Rezekify" in gw.process_text_message(chat_id=778899, text="/runway")
    assert "Pos Dana" in gw.process_text_message(chat_id=778899, text="/vaults") or "pos dana" in gw.process_text_message(chat_id=778899, text="/vaults").lower()
    assert "Daftar Model AI" in gw.process_text_message(chat_id=778899, text="/model")
    assert "/runway" in gw.process_text_message(chat_id=778899, text="/help")

    # 2. Cross-channel media burst: 1 Web receipt + 1 Web voice = 2 -> 3rd Telegram photo/voice blocked
    RateLimiter.reset_all()
    cfg.is_shared_ai_paused = False
    db_session.commit()
    jpeg_bytes = _make_test_jpeg()
    ogg_bytes = b"OggS\x00\x02valid-ogg-audio-payload"

    with (
        patch(
            "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
            new_callable=AsyncMock,
            return_value={"reply": "Struk dicatat", "transaction_id": None, "transaction": None},
        ),
        patch(
            "rezekify.agent.orchestrator.AgentOrchestrator.handle_voice_async",
            new_callable=AsyncMock,
            return_value={"reply": "Suara dicatat", "transcription": "beli kopi 15rb", "transaction_id": None, "transaction": None},
        ),
    ):
        r_receipt = api_client.post(
            "/api/v1/dashboard/ai-receipt",
            files={"file": ("struk.jpg", io.BytesIO(jpeg_bytes), "image/jpeg")},
        )
        r_voice = api_client.post(
            "/api/v1/dashboard/ai-voice",
            files={"file": ("voice.ogg", io.BytesIO(ogg_bytes), "audio/ogg")},
        )
        assert r_receipt.status_code == 200
        assert r_voice.status_code == 200

        r_voice_limited = api_client.post(
            "/api/v1/dashboard/ai-voice",
            files={"file": ("voice2.ogg", io.BytesIO(ogg_bytes), "audio/ogg")},
        )
        assert r_voice_limited.status_code == 429

    tg_photo_limited = gw.process_photo_message(chat_id=778899, image_bytes=jpeg_bytes)
    tg_voice_limited = gw.process_voice_message(chat_id=778899, audio_bytes=ogg_bytes)
    assert "terlalu cepat" in tg_photo_limited.lower() or "tunggu" in tg_photo_limited.lower()
    assert "terlalu cepat" in tg_voice_limited.lower() or "tunggu" in tg_voice_limited.lower()


def test_settings_endpoint_includes_accurate_shared_quota(api_client, db_session):
    user = _create_user(db_session, email="settings_quota@rezekify.id", custom_daily_ai_limit=25)
    cfg = get_or_create_platform_config(db_session)
    cfg.is_shared_ai_paused = False
    cfg.global_daily_shared_cap = 100
    today_wib = app_today()
    db_session.add(
        UserDailyAIUsage(
            user_id=user.id,
            usage_date=today_wib,
            request_count=7,
            bonus_quota=5,
        )
    )
    db_session.add(PlatformDailyAIUsage(usage_date=today_wib, request_count=40))
    db_session.commit()

    app.dependency_overrides[get_current_user] = lambda: user
    resp = api_client.get("/api/v1/settings")
    assert resp.status_code == 200
    sq = resp.json()["ai"]["shared_quota"]
    assert sq == {
        "daily_limit": 25,
        "used_today": 7,
        "bonus_today": 5,
        "remaining_today": 23,
        "is_paused": False,
        "is_global_cap_reached": False,
    }


def test_rate_limiter_reset_all_clears_dynamic_burst_buckets(db_session):
    user = _create_user(db_session, email="reset@rezekify.id")
    cfg = get_or_create_platform_config(db_session)
    cfg.burst_chat_per_minute = 1
    db_session.commit()

    assert check_burst_rate_limit(user.id, is_media=False, is_byok=False, config=cfg) == 0
    assert check_burst_rate_limit(user.id, is_media=False, is_byok=False, config=cfg) > 0

    RateLimiter.reset_all()
    assert check_burst_rate_limit(user.id, is_media=False, is_byok=False, config=cfg) == 0
