"""Tests for Fase 2: Multi-provider Shared AI runtime, Auto rotation, and Settings model switching."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient
import httpx
import pytest

from rezekify.agent.key_pool import RotaryKeyPool
from rezekify.agent.orchestrator import AgentOrchestrator
from rezekify.agent.providers.base import (
    AuthError,
    ContextOverflowError,
    ProviderTimeoutError,
    RateLimitError,
)
from rezekify.api.deps import get_current_user, get_db
from rezekify.api.main import app
from rezekify.core.crypto import encrypt_key
from rezekify.db.models import (
    AIProvider,
    Account,
    AccountType,
    SharedAIKey,
    SharedAIModel,
    SharedAIProtocol,
    SharedAIProvider,
    User,
    UserSettings,
)
from rezekify.services.shared_ai import (
    build_shared_model_options,
    has_configured_shared_providers,
    mark_key_cooldown,
    reset_key_cooldown,
    resolve_shared_execution_plan,
)


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _seed_user_with_account(db_session, email: str = "shared@rezekify.id") -> User:
    user = User(email=email, password_hash="hashed", full_name="Shared Tester")
    db_session.add(user)
    db_session.flush()
    acc = Account(
        user_id=user.id,
        name="BCA",
        account_type=AccountType.BANK,
        current_balance=Decimal("1000000.00"),
    )
    db_session.add(acc)
    from rezekify.db.models import Category, CategoryType

    db_session.add(Category(user_id=user.id, name="Makanan", category_type=CategoryType.EXPENSE))
    db_session.commit()
    db_session.refresh(user)
    return user


def _create_provider(
    db_session,
    *,
    name: str,
    protocol: SharedAIProtocol,
    priority: int,
    base_url: str | None = None,
    is_enabled: bool = True,
) -> SharedAIProvider:
    prov = SharedAIProvider(
        name=name,
        protocol=protocol,
        base_url=base_url,
        priority=priority,
        is_enabled=is_enabled,
    )
    db_session.add(prov)
    db_session.flush()
    return prov


def _add_key(
    db_session,
    provider: SharedAIProvider,
    *,
    label: str,
    raw_key: str,
    is_enabled: bool = True,
    cooldown_until: datetime | None = None,
) -> SharedAIKey:
    key = SharedAIKey(
        provider_id=provider.id,
        label=label,
        encrypted_key=encrypt_key(raw_key),
        key_hint=f"...{raw_key[-4:]}",
        is_enabled=is_enabled,
        cooldown_until=cooldown_until,
    )
    db_session.add(key)
    db_session.flush()
    return key


def _add_model(
    db_session,
    provider: SharedAIProvider,
    *,
    model_name: str,
    display_name: str,
    priority: int = 100,
    supports_text: bool = True,
    supports_vision: bool = False,
    supports_audio: bool = False,
    is_enabled: bool = True,
    is_user_selectable: bool = True,
) -> SharedAIModel:
    model = SharedAIModel(
        provider_id=provider.id,
        model_name=model_name,
        display_name=display_name,
        supports_text=supports_text,
        supports_vision=supports_vision,
        supports_audio=supports_audio,
        priority=priority,
        is_enabled=is_enabled,
        is_user_selectable=is_user_selectable,
    )
    db_session.add(model)
    db_session.flush()
    return model


def test_candidate_ordering_and_modality_filtering(db_session):
    """Candidates are ordered by (model.priority ASC, provider.priority ASC) and filtered by modality."""
    assert has_configured_shared_providers(db_session) is False

    prov_b = _create_provider(
        db_session,
        name="OpenAI High",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=20,
    )
    prov_a = _create_provider(
        db_session,
        name="Gemini Top",
        protocol=SharedAIProtocol.GEMINI,
        priority=10,
    )
    prov_disabled = _create_provider(
        db_session,
        name="Disabled Prov",
        protocol=SharedAIProtocol.ANTHROPIC,
        base_url="https://api.anthropic.com",
        priority=1,
        is_enabled=False,
    )

    _add_key(db_session, prov_b, label="OAI-1", raw_key="sk-openai-1111")
    _add_key(db_session, prov_a, label="GEM-1", raw_key="AIzaGeminiKey1111")
    _add_key(
        db_session,
        prov_a,
        label="GEM-COOL",
        raw_key="AIzaGeminiCool2222",
        cooldown_until=datetime.now(timezone.utc) + timedelta(seconds=60),
    )
    _add_key(db_session, prov_disabled, label="DIS-1", raw_key="sk-ant-disabled1")

    _add_model(
        db_session,
        prov_b,
        model_name="gpt-4o-mini",
        display_name="GPT-4o Mini",
        priority=5,
        supports_text=True,
        supports_vision=False,
        supports_audio=False,
    )
    _add_model(
        db_session,
        prov_a,
        model_name="gemini-2.5-flash",
        display_name="Gemini 2.5 Flash",
        priority=10,
        supports_text=True,
        supports_vision=True,
        supports_audio=True,
    )
    _add_model(
        db_session,
        prov_b,
        model_name="gpt-4o",
        display_name="GPT-4o",
        priority=10,
        supports_text=True,
        supports_vision=True,
        supports_audio=False,
    )
    _add_model(
        db_session,
        prov_disabled,
        model_name="claude-3-5-sonnet",
        display_name="Claude",
        priority=1,
        supports_text=True,
        supports_vision=True,
    )
    db_session.commit()

    assert has_configured_shared_providers(db_session) is True

    text_plan = resolve_shared_execution_plan(db_session, modality="text")
    # gpt-4o-mini (model_prio=5) -> gemini-2.5-flash (model_prio=10, prov_prio=10) -> gpt-4o (model_prio=10, prov_prio=20)
    assert [c.model_name for c in text_plan] == ["gpt-4o-mini", "gemini-2.5-flash", "gpt-4o"]
    # Cooled GEM-COOL key and disabled provider were excluded; no plaintext key leaked in repr
    assert "AIzaGeminiKey1111" not in repr(text_plan)

    vision_plan = resolve_shared_execution_plan(db_session, modality="vision")
    assert [c.model_name for c in vision_plan] == ["gemini-2.5-flash", "gpt-4o"]

    audio_plan = resolve_shared_execution_plan(db_session, modality="audio")
    assert [c.model_name for c in audio_plan] == ["gemini-2.5-flash"]


def test_auto_rotates_keys_within_provider_on_rate_limit(db_session):
    """Auto mode rotates key #1 -> key #2 in same provider on 429 and marks key #1 cooldown."""
    user = _seed_user_with_account(db_session)
    prov = _create_provider(
        db_session,
        name="OpenAI Pool",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=1,
    )
    k1 = _add_key(db_session, prov, label="Key 1", raw_key="sk-key-one-1111")
    k2 = _add_key(db_session, prov, label="Key 2", raw_key="sk-key-two-2222")
    _add_model(
        db_session,
        prov,
        model_name="gpt-4o-mini",
        display_name="GPT-4o Mini",
        priority=1,
        supports_text=True,
    )
    db_session.commit()

    used_keys: list[str] = []
    req = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")

    def fake_post(self, url, **kwargs):
        auth = kwargs["headers"]["Authorization"]
        used_keys.append(auth)
        if "sk-key-one-1111" in auth:
            return httpx.Response(429, text='{"error":"rate_limit"}', request=req)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "thought": "Sudah lengkap",
                                    "final_response": "Kopi Rp 20.000 siap dicatat.",
                                }
                            )
                        }
                    }
                ]
            },
            request=req,
        )

    orch = AgentOrchestrator(db=db_session)
    with patch("httpx.Client.post", new=fake_post):
        res = orch.handle_message_with_meta(user_id=user.id, text="halo cek kopi")

    assert res["reply"] == "Kopi Rp 20.000 siap dicatat."
    assert len(used_keys) == 2
    assert "Bearer sk-key-one-1111" in used_keys[0]
    assert "Bearer sk-key-two-2222" in used_keys[1]

    db_session.refresh(k1)
    db_session.refresh(k2)
    assert k1.failure_count == 1
    assert k1.cooldown_until is not None
    assert _as_utc(k1.cooldown_until) > datetime.now(timezone.utc)
    assert k1.last_error is not None
    assert "sk-key-one-1111" not in k1.last_error
    assert k2.failure_count == 0
    assert k2.cooldown_until is None


def test_auto_failover_across_providers_in_single_turn(db_session):
    """Auto mode fails over from OpenAI (401/503) to Anthropic within the same user request."""
    user = _seed_user_with_account(db_session, email="failover@rezekify.id")
    prov_openai = _create_provider(
        db_session,
        name="OpenAI Primary",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=1,
    )
    prov_ant = _create_provider(
        db_session,
        name="Anthropic Backup",
        protocol=SharedAIProtocol.ANTHROPIC,
        base_url="https://api.anthropic.com",
        priority=2,
    )
    k_oai = _add_key(db_session, prov_openai, label="OAI-Auth-Bad", raw_key="sk-oai-secret-9999")
    k_ant = _add_key(db_session, prov_ant, label="ANT-Good", raw_key="sk-ant-good-8888")
    _add_model(
        db_session,
        prov_openai,
        model_name="gpt-4o",
        display_name="GPT-4o",
        priority=1,
        supports_text=True,
        supports_vision=True,
    )
    _add_model(
        db_session,
        prov_ant,
        model_name="claude-3-5-sonnet-latest",
        display_name="Claude 3.5 Sonnet",
        priority=2,
        supports_text=True,
        supports_vision=True,
    )
    db_session.commit()

    def fake_post(self, url, **kwargs):
        url_str = str(url)
        req = httpx.Request("POST", url_str)
        if "openai.com" in url_str:
            return httpx.Response(401, text='{"error":"invalid_api_key sk-oai-secret-9999"}', request=req)
        return httpx.Response(
            200,
            json={
                "content": [
                    {
                        "type": "text",
                        "text": json.dumps(
                            {
                                "action": "expense",
                                "amount": 25000,
                                "account_name": "BCA",
                                "category_name": "Makanan",
                                "note": "Struk Kopi",
                            }
                        ),
                    }
                ]
            },
            request=req,
        )

    orch = AgentOrchestrator(db=db_session)
    with patch("httpx.Client.post", new=fake_post):
        res = orch.handle_message_with_meta(
            user_id=user.id,
            text="catat struk ini",
            image_bytes=b"\xff\xd8\xff\xe0dummy",
            mime_type="image/jpeg",
        )

    assert res["transaction"] is None
    assert res["draft"] is not None
    assert Decimal(str(res["draft"]["amount"])) == Decimal("25000")

    db_session.refresh(k_oai)
    db_session.refresh(k_ant)
    assert k_oai.failure_count == 1
    assert k_oai.cooldown_until is not None
    # 401 AuthError gets ~300s cooldown (> 120s)
    remaining = (_as_utc(k_oai.cooldown_until) - datetime.now(timezone.utc)).total_seconds()
    assert remaining > 120
    assert "sk-oai-secret-9999" not in (k_oai.last_error or "")
    assert k_ant.failure_count == 0


def test_auto_propagates_context_overflow_without_cross_provider_retry(db_session):
    """ContextOverflowError stops immediately without trying provider #2 or cooling down key."""
    user = _seed_user_with_account(db_session, email="overflow@rezekify.id")
    prov1 = _create_provider(
        db_session,
        name="OpenAI 1",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=1,
    )
    prov2 = _create_provider(
        db_session,
        name="Anthropic 2",
        protocol=SharedAIProtocol.ANTHROPIC,
        base_url="https://api.anthropic.com",
        priority=2,
    )
    k1 = _add_key(db_session, prov1, label="K1", raw_key="sk-overflow-1111")
    _add_key(db_session, prov2, label="K2", raw_key="sk-ant-never-2222")
    _add_model(db_session, prov1, model_name="gpt-4o-mini", display_name="GPT-4o Mini", priority=1)
    _add_model(db_session, prov2, model_name="claude-3-5-sonnet", display_name="Claude", priority=2)
    db_session.commit()

    called_urls: list[str] = []

    def fake_post(self, url, **kwargs):
        called_urls.append(str(url))
        req = httpx.Request("POST", str(url))
        return httpx.Response(
            400,
            text='{"error":{"code":"context_length_exceeded","message":"maximum context length"}}',
            request=req,
        )

    orch = AgentOrchestrator(db=db_session)
    with patch("httpx.Client.post", new=fake_post):
        res = orch.handle_message_with_meta(user_id=user.id, text="ringkas semua transaksi")

    assert len(called_urls) == 1
    assert "openai.com" in called_urls[0]
    assert "terlalu panjang" in res["reply"].lower()
    db_session.refresh(k1)
    assert k1.failure_count == 0
    assert k1.cooldown_until is None


def test_all_providers_failed_returns_shared_error(db_session):
    """When every enabled shared provider/key fails, returns shared_error and calm Indonesian copy."""
    user = _seed_user_with_account(db_session, email="allfail@rezekify.id")
    prov1 = _create_provider(
        db_session,
        name="Gemini 1",
        protocol=SharedAIProtocol.GEMINI,
        priority=1,
    )
    prov2 = _create_provider(
        db_session,
        name="OpenAI 2",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=2,
    )
    _add_key(db_session, prov1, label="G1", raw_key="AIzaBadGeminiKey11")
    _add_key(db_session, prov2, label="O1", raw_key="sk-bad-openai-2222")
    _add_model(db_session, prov1, model_name="gemini-2.5-flash", display_name="Gemini", priority=1)
    _add_model(db_session, prov2, model_name="gpt-4o-mini", display_name="GPT-4o Mini", priority=2)
    db_session.commit()

    fake_gem = MagicMock()
    fake_gem.models.generate_content.side_effect = Exception("503 Service Unavailable")

    def fake_post(self, url, **kwargs):
        req = httpx.Request("POST", str(url))
        return httpx.Response(429, text="rate limit", request=req)

    orch = AgentOrchestrator(db=db_session)
    with patch("google.genai.Client", return_value=fake_gem), patch("httpx.Client.post", new=fake_post):
        entities = orch.extract_entities(text="beli bakso 15rb", user_id=user.id)
        assert entities["action"] == "shared_error"
        assert entities["reason"] == "all_providers_failed"

        # Second call: every key is now cooling down, so the reply must say
        # temporary pause instead of blaming platform busyness.
        res = orch.handle_message_with_meta(user_id=user.id, text="cek pengeluaran saya")

    assert "jeda sementara" in res["reply"].lower()
    assert "byok" in res["reply"].lower()


def test_manual_shared_model_selection_does_not_failover_to_other_model(db_session):
    """Manual shared_model_id rotates keys in its provider ONLY and suggests Auto when it fails."""
    user = _seed_user_with_account(db_session, email="manual@rezekify.id")
    prov1 = _create_provider(
        db_session,
        name="OpenAI",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=1,
    )
    prov2 = _create_provider(
        db_session,
        name="Anthropic",
        protocol=SharedAIProtocol.ANTHROPIC,
        base_url="https://api.anthropic.com",
        priority=2,
    )
    _add_key(db_session, prov1, label="O1", raw_key="sk-oai-one-1111")
    _add_key(db_session, prov1, label="O2", raw_key="sk-oai-two-2222")
    _add_key(db_session, prov2, label="A1", raw_key="sk-ant-three-3333")
    m_oai = _add_model(db_session, prov1, model_name="gpt-4o-mini", display_name="GPT-4o Mini", priority=1)
    _add_model(db_session, prov2, model_name="claude-3-5-sonnet", display_name="Claude", priority=2)

    settings_rec = UserSettings(
        user_id=user.id,
        ai_provider=AIProvider.SYSTEM,
        is_custom_ai_enabled=False,
        shared_model_id=m_oai.id,
        ai_model="gpt-4o-mini",
    )
    db_session.add(settings_rec)
    db_session.commit()

    called_urls: list[str] = []

    def fake_post(self, url, **kwargs):
        called_urls.append(str(url))
        req = httpx.Request("POST", str(url))
        return httpx.Response(503, text="upstream down", request=req)

    orch = AgentOrchestrator(db=db_session)
    with patch("httpx.Client.post", new=fake_post):
        res = orch.handle_message_with_meta(user_id=user.id, text="catat makan 15rb")

    # Tried both OpenAI keys, never touched Anthropic
    assert len(called_urls) == 2
    assert all("openai.com" in u for u in called_urls)
    assert "Auto (Rotasi Otomatis)" in res["reply"]


def test_db_empty_falls_back_to_env_rotary_key_pool(db_session):
    """When shared_ai_providers is empty, AgentOrchestrator seamlessly uses RotaryKeyPool (.env)."""
    user = _seed_user_with_account(db_session, email="fallback@rezekify.id")
    assert has_configured_shared_providers(db_session) is False

    pool = RotaryKeyPool(keys=["ENV_KEY_1"])
    fake_client = MagicMock()
    fake_client.models.generate_content.return_value = SimpleNamespace(
        text=json.dumps({"thought": "Ok", "final_response": "Fallback env berjalan lancar."})
    )

    orch = AgentOrchestrator(db=db_session, key_pool=pool)
    with patch.object(pool, "get_gemini_client", return_value=fake_client):
        res = orch.handle_message_with_meta(user_id=user.id, text="halo")

    assert res["reply"] == "Fallback env berjalan lancar."


@pytest.mark.asyncio
async def test_async_shared_auto_failover_and_audio(db_session):
    """Async chat & voice paths use shared execution plan with cross-provider failover."""
    user = _seed_user_with_account(db_session, email="async@rezekify.id")
    prov_gem = _create_provider(db_session, name="Gemini", protocol=SharedAIProtocol.GEMINI, priority=1)
    prov_oai = _create_provider(
        db_session,
        name="OpenAI",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=2,
    )
    _add_key(db_session, prov_gem, label="G1", raw_key="AIzaAsyncGem1111")
    _add_key(db_session, prov_oai, label="O1", raw_key="sk-async-oai-2222")
    _add_model(
        db_session,
        prov_gem,
        model_name="gemini-2.5-flash",
        display_name="Gemini 2.5 Flash",
        priority=1,
        supports_text=True,
        supports_vision=True,
        supports_audio=True,
    )
    _add_model(
        db_session,
        prov_oai,
        model_name="gpt-4o-mini",
        display_name="GPT-4o Mini",
        priority=2,
        supports_text=True,
        supports_vision=True,
        supports_audio=True,
    )
    db_session.commit()

    async def fake_async_post(self, url, **kwargs):
        url_str = str(url)
        req = httpx.Request("POST", url_str)
        if "generativelanguage.googleapis.com" in url_str:
            return httpx.Response(429, text="quota exhausted", request=req)
        return httpx.Response(500, text="fail", request=req)

    def fake_sync_post(self, url, **kwargs):
        url_str = str(url)
        req = httpx.Request("POST", url_str)
        if "/audio/transcriptions" in url_str:
            return httpx.Response(200, json={"text": "beli kopi 18 ribu pakai BCA"}, request=req)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "action": "expense",
                                    "amount": 18000,
                                    "account_name": "BCA",
                                    "category_name": "Makanan",
                                    "note": "Kopi",
                                }
                            )
                        }
                    }
                ]
            },
            request=req,
        )

    orch = AgentOrchestrator(db=db_session)
    with patch("httpx.AsyncClient.post", new=fake_async_post), patch("httpx.Client.post", new=fake_sync_post):
        voice_res = await orch.handle_voice_async(
            user_id=user.id,
            audio_bytes=b"OggS\x00\x02dummy-audio",
            mime_type="audio/ogg",
        )

    assert voice_res["success"] is True
    assert voice_res["transcription"] == "beli kopi 18 ribu pakai BCA"
    assert voice_res["transaction"] is None
    assert Decimal(str(voice_res["draft"]["amount"])) == Decimal("18000")


def test_mark_and_reset_key_cooldown_durations(db_session):
    """AuthError/402 gets 300s cooldown; 429/timeout gets 60s; reset clears state."""
    prov = _create_provider(db_session, name="P", protocol=SharedAIProtocol.OPENAI, base_url="https://api.openai.com/v1", priority=1)
    k = _add_key(db_session, prov, label="K", raw_key="sk-secret-key-0001")
    db_session.commit()

    mark_key_cooldown(db_session, k.id, RateLimitError("429 sk-secret-key-0001"))
    db_session.refresh(k)
    rem_60 = (_as_utc(k.cooldown_until) - datetime.now(timezone.utc)).total_seconds()
    assert 30 < rem_60 <= 65
    assert "sk-secret-key-0001" not in (k.last_error or "")

    mark_key_cooldown(db_session, k.id, AuthError("401"))
    db_session.refresh(k)
    rem_300 = (_as_utc(k.cooldown_until) - datetime.now(timezone.utc)).total_seconds()
    assert 250 < rem_300 <= 305
    assert k.failure_count == 2

    reset_key_cooldown(db_session, k.id)
    db_session.refresh(k)
    assert k.cooldown_until is None
    assert k.failure_count == 0
    assert k.last_error is None
    assert k.last_used_at is not None


def test_settings_endpoints_list_and_switch_shared_models(db_session):
    """GET /settings lists Auto first + selectable shared models; PUT switches and rejects disabled models."""
    user = _seed_user_with_account(db_session, email="settings@rezekify.id")
    prov = _create_provider(
        db_session,
        name="OpenAI Shared",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=1,
    )
    prov_off = _create_provider(
        db_session,
        name="Off Provider",
        protocol=SharedAIProtocol.GEMINI,
        priority=2,
        is_enabled=False,
    )
    m_sel = _add_model(
        db_session,
        prov,
        model_name="gpt-4o-mini",
        display_name="GPT-4o Mini",
        priority=1,
        supports_text=True,
        supports_vision=True,
        is_enabled=True,
        is_user_selectable=True,
    )
    m_hidden = _add_model(
        db_session,
        prov,
        model_name="gpt-4o-internal",
        display_name="Internal Only",
        priority=2,
        is_enabled=True,
        is_user_selectable=False,
    )
    m_disabled = _add_model(
        db_session,
        prov,
        model_name="gpt-3.5",
        display_name="Disabled",
        priority=3,
        is_enabled=False,
        is_user_selectable=True,
    )
    m_off_prov = _add_model(
        db_session,
        prov_off,
        model_name="gemini-2.5-pro",
        display_name="Gemini Pro",
        priority=4,
        is_enabled=True,
        is_user_selectable=True,
    )
    db_session.commit()

    def _get_db():
        yield db_session

    def _get_user():
        return user

    app.dependency_overrides[get_db] = _get_db
    app.dependency_overrides[get_current_user] = _get_user
    client = TestClient(app, raise_server_exceptions=False)
    try:
        res = client.get("/api/v1/settings")
        assert res.status_code == 200
        ai = res.json()["ai"]
        assert ai["active_shared_model_id"] is None
        avail = ai["available_models"]
        assert len(avail) == 2
        assert avail[0]["source"] == "SYSTEM"
        assert avail[0]["shared_model_id"] is None
        assert avail[0]["model"] == "auto"
        assert avail[0]["label"] == "Model Bawaan Platform: Auto (Rotasi Otomatis)"

        assert avail[1]["source"] == "SYSTEM"
        assert avail[1]["shared_model_id"] == str(m_sel.id)
        assert avail[1]["model"] == "gpt-4o-mini"
        assert set(avail[1]["capabilities"]) == {"text", "vision"}

        # Switch to specific shared model
        sw = client.put(
            "/api/v1/settings/ai/active-model",
            json={
                "provider": "SYSTEM",
                "shared_model_id": str(m_sel.id),
                "model": "gpt-4o-mini",
            },
        )
        assert sw.status_code == 200
        sw_data = sw.json()
        assert sw_data["active_shared_model_id"] == str(m_sel.id)
        assert sw_data["model"] == "gpt-4o-mini"
        assert sw_data["is_custom_ai_enabled"] is False

        # Switch back to Auto
        sw_auto = client.put(
            "/api/v1/settings/ai/active-model",
            json={"provider": "SYSTEM", "shared_model_id": None, "model": "auto"},
        )
        assert sw_auto.status_code == 200
        assert sw_auto.json()["active_shared_model_id"] is None
        assert sw_auto.json()["model"] == "auto"

        # Hidden / disabled / disabled-provider shared models return 400
        for bad_id in (m_hidden.id, m_disabled.id, m_off_prov.id):
            bad_res = client.put(
                "/api/v1/settings/ai/active-model",
                json={"provider": "SYSTEM", "shared_model_id": str(bad_id), "model": "x"},
            )
            assert bad_res.status_code == 400
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(get_current_user, None)


def test_telegram_model_command_lists_and_switches_shared_models(db_session):
    """Telegram /model lists Auto + enabled shared models and switches shared_model_id cleanly."""
    from rezekify.gateway.telegram_bot import TelegramGateway

    user = _seed_user_with_account(db_session, email="tg_shared@rezekify.id")
    user.telegram_chat_id = 998877
    prov = _create_provider(
        db_session,
        name="Gemini Shared",
        protocol=SharedAIProtocol.GEMINI,
        priority=1,
    )
    m_shared = _add_model(
        db_session,
        prov,
        model_name="gemini-2.5-flash",
        display_name="Gemini 2.5 Flash",
        priority=1,
        is_enabled=True,
        is_user_selectable=True,
    )
    db_session.commit()

    gateway = TelegramGateway(db_session)
    listing = gateway.process_text_message(chat_id=998877, text="/model")
    assert "[0] Model Bawaan Platform — Auto (Rotasi Otomatis) ✅" in listing
    assert "[1] Gemini Shared — <code>gemini-2.5-flash</code>" in listing

    sw_shared = gateway.process_text_message(chat_id=998877, text="/model 1")
    assert "Gemini Shared" in sw_shared
    settings_rec = db_session.query(UserSettings).filter_by(user_id=user.id).first()
    assert settings_rec.shared_model_id == m_shared.id
    assert settings_rec.ai_provider == AIProvider.SYSTEM

    listing_after = gateway.process_text_message(chat_id=998877, text="/model")
    assert "[0] Model Bawaan Platform — Auto (Rotasi Otomatis) ✅" not in listing_after
    assert "[1] Gemini Shared — <code>gemini-2.5-flash</code> ✅" in listing_after

    sw_auto = gateway.process_text_message(chat_id=998877, text="/model 0")
    assert "Auto (Rotasi Otomatis)" in sw_auto
    db_session.refresh(settings_rec)
    assert settings_rec.shared_model_id is None
    assert settings_rec.ai_model == "auto"


def test_openai_compatible_adapter_resolves_transcribe_model():
    """OpenAICompatibleAdapter selects explicit whisper/transcribe model, Groq turbo, or whisper-1."""
    from rezekify.agent.providers.base import BYOKConfig
    from rezekify.agent.providers.openai_compatible import OpenAICompatibleAdapter

    cases = [
        ("https://api.openai.com/v1", "gpt-4o-mini", "whisper-1"),
        ("https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", "whisper-large-v3-turbo"),
        ("https://api.openai.com/v1", "gpt-4o-transcribe", "gpt-4o-transcribe"),
        ("https://api.groq.com/openai/v1", "whisper-large-v3", "whisper-large-v3"),
    ]
    for base_url, chat_model, expected_stt_model in cases:
        captured_models: list[str] = []

        def fake_post(self, url, **kwargs):
            url_str = str(url)
            req = httpx.Request("POST", url_str)
            if "/audio/transcriptions" in url_str:
                captured_models.append(str((kwargs.get("data") or {}).get("model")))
                return httpx.Response(200, json={"text": "   "}, request=req)
            return httpx.Response(500, text="unexpected", request=req)

        adapter = OpenAICompatibleAdapter(
            BYOKConfig(protocol="OPENAI", base_url=base_url, model=chat_model, api_key="sk-test-key")
        )
        with patch("httpx.Client.post", new=fake_post):
            adapter.process_audio(b"OggS\x00dummy", mime_type="audio/ogg")

        assert captured_models == [expected_stt_model]



def _seed_single_shared_model(db_session, *, email, supports_text=True, cooldown_until=None, key_enabled=True):
    user = _seed_user_with_account(db_session, email=email)
    prov = _create_provider(
        db_session,
        name="Open Router",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://openrouter.ai/api/v1",
        priority=1,
    )
    key = _add_key(
        db_session, prov, label="pub", raw_key="sk-or-test-7035",
        is_enabled=key_enabled, cooldown_until=cooldown_until,
    )
    model = _add_model(
        db_session, prov, model_name="model-x", display_name="Model X",
        supports_text=supports_text, is_enabled=True, is_user_selectable=True,
    )
    db_session.commit()
    return user, prov, key, model


def test_text_unsupported_model_not_offered_and_auto_reports_configuration(db_session):
    """Active+selectable but supports_text=False must not look ready; Auto says configuration, not busy."""
    user, _prov, _key, _model = _seed_single_shared_model(
        db_session, email="notext@rezekify.id", supports_text=False
    )
    options = build_shared_model_options(db_session)
    assert [o.shared_model_id for o in options] == [None]
    assert resolve_shared_execution_plan(db_session, modality="text") == []

    orch = AgentOrchestrator(db=db_session)
    entities = orch.extract_entities(text="beli bakso 15rb", user_id=user.id)
    assert entities["action"] == "shared_error"
    assert entities["reason"] == "no_candidate_configuration"

    res = orch.handle_message_with_meta(user_id=user.id, text="beli bakso 15rb")
    assert "belum siap" in res["reply"].lower()
    assert "sedang sibuk" not in res["reply"].lower()


def test_cooldown_key_keeps_model_listed_and_auto_reports_cooldown(db_session):
    """Cooldown empties the plan but the model stays listed; Auto says temporary pause, not busy."""
    user, _prov, _key, model = _seed_single_shared_model(
        db_session,
        email="cooldown@rezekify.id",
        cooldown_until=datetime.now(timezone.utc) + timedelta(seconds=240),
    )
    options = build_shared_model_options(db_session)
    assert str(model.id) in [o.shared_model_id for o in options]
    assert resolve_shared_execution_plan(db_session, modality="text") == []

    orch = AgentOrchestrator(db=db_session)
    entities = orch.extract_entities(text="beli bakso 15rb", user_id=user.id)
    assert entities["action"] == "shared_error"
    assert entities["reason"] == "no_candidate_cooldown"

    res = orch.handle_message_with_meta(user_id=user.id, text="beli bakso 15rb")
    assert "jeda sementara" in res["reply"].lower()
    assert "sedang sibuk" not in res["reply"].lower()


def test_disabled_key_auto_reports_configuration(db_session):
    """No enabled key is a configuration problem, not platform busyness."""
    user, _prov, _key, _model = _seed_single_shared_model(
        db_session, email="nokey@rezekify.id", key_enabled=False
    )
    orch = AgentOrchestrator(db=db_session)
    entities = orch.extract_entities(text="beli bakso 15rb", user_id=user.id)
    assert entities["reason"] == "no_candidate_configuration"


def test_healthy_auto_candidate_is_actually_called(db_session):
    """Active+selectable+text+healthy key: Auto must call that model and succeed."""
    user, _prov, _key, _model = _seed_single_shared_model(
        db_session, email="healthy@rezekify.id"
    )
    called: list[str] = []

    def fake_post(self, url, **kwargs):
        called.append(str(url))
        req = httpx.Request("POST", str(url))
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps(
                {"thought": "ok", "final_response": "Siap, dicatat."}
            )}}]},
            request=req,
        )

    orch = AgentOrchestrator(db=db_session)
    with patch("httpx.Client.post", new=fake_post):
        res = orch.handle_message_with_meta(user_id=user.id, text="halo")
    assert called and "openrouter.ai" in called[0]
    assert res["reply"] == "Siap, dicatat."


def test_provider_failure_keeps_original_error_in_log_and_key(db_session, caplog):
    """All candidates failing keeps the busy reply but logs/records the original provider error."""
    import logging

    user, _prov, key, _model = _seed_single_shared_model(
        db_session, email="provfail@rezekify.id"
    )

    def fake_post(self, url, **kwargs):
        req = httpx.Request("POST", str(url))
        return httpx.Response(402, text='{"error":"insufficient credits"}', request=req)

    orch = AgentOrchestrator(db=db_session)
    runtime_logger = logging.getLogger("rezekify.agent.runtime")
    runtime_logger.disabled = False
    runtime_logger.propagate = True
    with caplog.at_level(logging.WARNING, logger="rezekify.agent.runtime"), patch(
        "httpx.Client.post", new=fake_post
    ):
        entities = orch.extract_entities(text="beli bakso 15rb", user_id=user.id)
    assert entities["reason"] == "all_providers_failed"
    assert "402" in caplog.text
    assert "sk-or-test-7035" not in caplog.text
    db_session.refresh(key)
    assert key.last_error and "402" in key.last_error
