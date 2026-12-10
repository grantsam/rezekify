"""TDD tests for Admin Shared AI model discovery and batch model import."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
import uuid

from fastapi.testclient import TestClient
import httpx
import pytest

from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.core.crypto import encrypt_key
from rezekify.core.security import create_access_token
from rezekify.db.models import (
    AdminAuditLog,
    SharedAIKey,
    SharedAIModel,
    SharedAIProtocol,
    SharedAIProvider,
    User,
)
from rezekify.services.model_discovery import infer_model_capabilities
from tests.test_api_endpoints import override_get_db


@pytest.fixture
def discovery_client(db_session):
    """Isolated TestClient with admin & non-admin users for model discovery tests."""

    def _get_db():
        yield db_session

    app.dependency_overrides[get_db] = _get_db
    client = TestClient(app, raise_server_exceptions=False)

    admin = User(
        email="admin-disc@rezekify.id",
        password_hash="hashed",
        full_name="Admin Discovery",
        is_admin=True,
    )
    member = User(
        email="member-disc@rezekify.id",
        password_hash="hashed",
        full_name="Member Discovery",
        is_admin=False,
    )
    db_session.add_all([admin, member])
    db_session.commit()
    db_session.refresh(admin)
    db_session.refresh(member)

    admin_token = create_access_token({"sub": str(admin.id), "email": admin.email})
    member_token = create_access_token({"sub": str(member.id), "email": member.email})

    yield {
        "client": client,
        "db": db_session,
        "admin": admin,
        "member": member,
        "admin_headers": {"Authorization": f"Bearer {admin_token}"},
        "member_headers": {"Authorization": f"Bearer {member_token}"},
    }
    app.dependency_overrides[get_db] = override_get_db


def _seed_provider(
    db,
    name: str,
    protocol: SharedAIProtocol,
    base_url: str | None = None,
    raw_key: str | None = "sk-test-secret-key-123456",
) -> SharedAIProvider:
    provider = SharedAIProvider(name=name, protocol=protocol, base_url=base_url, priority=10)
    db.add(provider)
    db.flush()
    if raw_key is not None:
        db.add(
            SharedAIKey(
                provider_id=provider.id,
                label="Primary",
                encrypted_key=encrypt_key(raw_key),
                key_hint="...3456",
                is_enabled=True,
            )
        )
    db.commit()
    db.refresh(provider)
    return provider


def _mock_httpx_get(json_payload: dict, status_code: int = 200):
    resp = MagicMock(spec=httpx.Response)
    resp.status_code = status_code
    resp.json.return_value = json_payload
    resp.text = str(json_payload)
    mock_client = MagicMock()
    mock_client.__enter__.return_value = mock_client
    mock_client.__exit__.return_value = False
    mock_client.get.return_value = resp
    return mock_client


def test_infer_model_capabilities_direct():
    """infer_model_capabilities respects explicit modalities, modality strings, and name heuristics."""
    assert infer_model_capabilities("any/model", input_modalities=["text", "image"]) == (True, True, False)
    assert infer_model_capabilities("any/model", input_modalities=["text", "audio"]) == (True, False, True)
    assert infer_model_capabilities("any/model", input_modalities=["text"]) == (True, False, False)
    assert infer_model_capabilities("any/model", modality_str="text+image->text") == (True, True, False)
    assert infer_model_capabilities("whisper-large-v3") == (False, False, True)
    assert infer_model_capabilities("meta-llama/llama-4-scout-17b-16e-instruct") == (True, True, False)
    assert infer_model_capabilities("llama-3.3-70b-versatile") == (True, False, False)
    assert infer_model_capabilities("gemini-2.5-flash") == (True, True, True)
    assert infer_model_capabilities("claude-sonnet-4-20250514") == (True, True, False)


def test_discover_and_batch_require_auth_and_admin_rbac(discovery_client):
    """Unauthenticated gets 401 and non-admin gets 403 on discovery and batch endpoints."""
    client = discovery_client["client"]
    member_headers = discovery_client["member_headers"]
    dummy_id = str(uuid.uuid4())

    cases = [
        ("POST", f"/api/v1/admin/providers/{dummy_id}/discover-models", {}),
        (
            "POST",
            f"/api/v1/admin/providers/{dummy_id}/models/batch",
            {"models": [{"model_name": "gpt-4o-mini", "display_name": "GPT-4o Mini"}]},
        ),
    ]
    for method, path, payload in cases:
        unauth = client.request(method, path, json=payload)
        assert unauth.status_code == 401
        non_admin = client.request(method, path, json=payload, headers=member_headers)
        assert non_admin.status_code == 403


def test_discover_models_missing_provider_no_key_and_ssrf(discovery_client):
    """Handles 404 provider missing, 400 provider without keys, and 400 SSRF blocking."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]

    res_404 = client.post(f"/api/v1/admin/providers/{uuid.uuid4()}/discover-models", headers=headers)
    assert res_404.status_code == 404

    no_key_provider = _seed_provider(
        db, "No Key Provider", SharedAIProtocol.OPENAI, "https://api.openai.com/v1", raw_key=None
    )
    res_no_key = client.post(
        f"/api/v1/admin/providers/{no_key_provider.id}/discover-models", headers=headers
    )
    assert res_no_key.status_code == 400
    assert "kunci API" in res_no_key.json()["detail"]

    ssrf_provider = _seed_provider(
        db, "SSRF Provider", SharedAIProtocol.OPENAI, "https://evil-internal.example/v1"
    )
    with patch(
        "rezekify.agent.providers.base.socket.getaddrinfo",
        return_value=[(2, 1, 6, "", ("127.0.0.1", 443))],
    ):
        res_ssrf = client.post(
            f"/api/v1/admin/providers/{ssrf_provider.id}/discover-models", headers=headers
        )
    assert res_ssrf.status_code == 400
    assert "privat/loopback" in res_ssrf.json()["detail"]


def test_discover_models_openrouter_pricing_modalities_and_sorting(discovery_client):
    """OpenRouter parses pricing, :free suffix, input_modalities, context_length, and sorts free first."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]

    provider = _seed_provider(
        db, "OpenRouter", SharedAIProtocol.OPENAI, "https://openrouter.ai/api/v1", raw_key="sk-or-secret-999"
    )
    payload = {
        "data": [
            {
                "id": "anthropic/claude-3.5-sonnet",
                "name": "Anthropic: Claude 3.5 Sonnet",
                "context_length": 200000,
                "architecture": {"input_modalities": ["text", "image"]},
                "pricing": {"prompt": "0.000003", "completion": "0.000015"},
            },
            {
                "id": "google/gemini-2.0-flash-exp:free",
                "name": "Google: Gemini 2.0 Flash Exp (free)",
                "context_length": 1048576,
                "architecture": {"input_modalities": ["text", "image", "audio"]},
                "pricing": {"prompt": "0", "completion": "0"},
            },
            {
                "id": "meta-llama/llama-3.3-70b-instruct:free",
                "name": "Meta: Llama 3.3 70B (free)",
                "context_length": 131072,
                "architecture": {"input_modalities": ["text"]},
                "pricing": {"prompt": "0", "completion": "0"},
            },
            {
                "id": "custom/audio-transcriber",
                "name": "Custom Audio",
                "context_length": 32000,
                "architecture": {"input_modalities": ["text", "audio"]},
                "pricing": {"prompt": "0.0001", "completion": "0.0001"},
            },
        ]
    }
    mock_http = _mock_httpx_get(payload)
    with (
        patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]),
        patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_http),
    ):
        res = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)

    assert res.status_code == 200, res.text
    body = res.json()
    assert body["pricing_available"] is True
    assert body["protocol"] == "OPENAI"
    models = body["models"]
    assert len(models) == 4

    # Free models sorted before paid models
    assert models[0]["is_free"] is True
    assert models[1]["is_free"] is True
    assert models[2]["is_free"] is False
    assert models[3]["is_free"] is False

    by_id = {m["model_name"]: m for m in models}
    gem = by_id["google/gemini-2.0-flash-exp:free"]
    assert gem["is_free"] is True
    assert gem["free_tier_label"] == "Gratis"
    assert gem["supports_text"] is True
    assert gem["supports_vision"] is True
    assert gem["supports_audio"] is True
    assert gem["context_length"] == 1048576

    llama = by_id["meta-llama/llama-3.3-70b-instruct:free"]
    assert llama["supports_text"] is True
    assert llama["supports_vision"] is False
    assert llama["supports_audio"] is False

    claude = by_id["anthropic/claude-3.5-sonnet"]
    assert claude["is_free"] is False
    assert claude["free_tier_label"] == "Berbayar"
    assert claude["supports_text"] is True
    assert claude["supports_vision"] is True
    assert claude["supports_audio"] is False

    audio_m = by_id["custom/audio-transcriber"]
    assert audio_m["supports_text"] is True
    assert audio_m["supports_vision"] is False
    assert audio_m["supports_audio"] is True


def test_discover_models_groq_capabilities_and_free_tier(discovery_client):
    """Groq classifies whisper audio-only, llama-4 scout vision, and chat text models with is_free=True."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]

    provider = _seed_provider(
        db, "Groq", SharedAIProtocol.OPENAI, "https://api.groq.com/openai/v1", raw_key="gsk_secret_123456"
    )
    payload = {
        "data": [
            {"id": "whisper-large-v3", "context_window": 448, "active": True},
            {"id": "meta-llama/llama-4-scout-17b-16e-instruct", "context_window": 131072, "active": True},
            {"id": "llama-3.3-70b-versatile", "context_window": 131072, "active": True},
        ]
    }
    mock_http = _mock_httpx_get(payload)
    with (
        patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]),
        patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_http),
    ):
        res = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)

    assert res.status_code == 200, res.text
    by_id = {m["model_name"]: m for m in res.json()["models"]}

    whisper = by_id["whisper-large-v3"]
    assert whisper["is_free"] is True
    assert whisper["supports_audio"] is True
    assert whisper["supports_text"] is False
    assert whisper["supports_vision"] is False

    scout = by_id["meta-llama/llama-4-scout-17b-16e-instruct"]
    assert scout["is_free"] is True
    assert scout["supports_text"] is True
    assert scout["supports_vision"] is True
    assert scout["supports_audio"] is False
    assert scout["context_length"] == 131072

    llama = by_id["llama-3.3-70b-versatile"]
    assert llama["is_free"] is True
    assert llama["supports_text"] is True
    assert llama["supports_vision"] is False
    assert llama["supports_audio"] is False


def test_discover_models_generic_openai_without_pricing(discovery_client):
    """Generic OpenAI-compatible endpoints without pricing set pricing_available=False and is_free=None."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]

    provider = _seed_provider(
        db, "Custom OpenAI", SharedAIProtocol.OPENAI, "https://api.custom-ai.example/v1"
    )
    payload = {"data": [{"id": "gpt-4o-mini"}, {"id": "text-embedding-3-small"}]}
    mock_http = _mock_httpx_get(payload)
    with (
        patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]),
        patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_http),
    ):
        res = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)

    assert res.status_code == 200, res.text
    body = res.json()
    assert body["pricing_available"] is False
    assert len(body["models"]) >= 1
    first = body["models"][0]
    assert first["is_free"] is None
    assert first["free_tier_label"] == "Standar / Tidak tersedia"


def test_discover_models_gemini_filters_generate_content_and_marks_free(discovery_client):
    """Gemini strips models/ prefix, omits non-generateContent models, and marks free flash models."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]

    provider = _seed_provider(
        db, "Gemini", SharedAIProtocol.GEMINI, None, raw_key="AIzaSyGemDiscoverySecret"
    )
    fake_models = [
        SimpleNamespace(
            name="models/gemini-2.5-flash",
            display_name="Gemini 2.5 Flash",
            input_token_limit=1048576,
            supported_actions=["generateContent", "countTokens"],
        ),
        SimpleNamespace(
            name="models/gemini-2.0-flash",
            display_name="Gemini 2.0 Flash",
            input_token_limit=1048576,
            supported_actions=["generateContent"],
        ),
        SimpleNamespace(
            name="models/gemini-1.5-flash-8b",
            display_name="Gemini 1.5 Flash-8B",
            input_token_limit=1048576,
            supported_actions=["generateContent"],
        ),
        SimpleNamespace(
            name="models/gemini-2.5-pro",
            display_name="Gemini 2.5 Pro",
            input_token_limit=2097152,
            supported_actions=["generateContent"],
        ),
        SimpleNamespace(
            name="models/embedding-001",
            display_name="Embedding 001",
            input_token_limit=2048,
            supported_actions=["embedContent"],
        ),
        SimpleNamespace(
            name="models/imagen-3.0-generate-002",
            display_name="Imagen 3",
            input_token_limit=480,
            supported_actions=["predict"],
        ),
    ]
    fake_client = MagicMock()
    fake_client.models.list.return_value = fake_models

    with patch("google.genai.Client", return_value=fake_client) as mock_genai:
        res = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)

    assert res.status_code == 200, res.text
    mock_genai.assert_called_once_with(api_key="AIzaSyGemDiscoverySecret")
    body = res.json()
    names = [m["model_name"] for m in body["models"]]
    assert "embedding-001" not in names
    assert "imagen-3.0-generate-002" not in names
    assert all(not n.startswith("models/") for n in names)

    by_id = {m["model_name"]: m for m in body["models"]}
    for free_name in ("gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash-8b"):
        assert by_id[free_name]["is_free"] is True
        assert by_id[free_name]["supports_text"] is True
        assert by_id[free_name]["supports_vision"] is True
        assert by_id[free_name]["supports_audio"] is True

    assert by_id["gemini-2.5-pro"]["is_free"] is False
    assert by_id["gemini-2.5-pro"]["supports_text"] is True
    assert by_id["gemini-2.5-pro"]["supports_vision"] is True
    assert by_id["gemini-2.5-pro"]["supports_audio"] is True


def test_discover_models_anthropic_headers_and_capabilities(discovery_client):
    """Anthropic sends x-api-key and anthropic-version headers and sets vision for Claude 3+/4+."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]

    provider = _seed_provider(
        db, "Anthropic", SharedAIProtocol.ANTHROPIC, "https://api.anthropic.com", raw_key="sk-ant-secret-key"
    )
    payload = {
        "data": [
            {"id": "claude-sonnet-4-20250514", "display_name": "Claude Sonnet 4"},
            {"id": "claude-3-5-haiku-latest", "display_name": "Claude 3.5 Haiku"},
            {"id": "claude-2.1", "display_name": "Claude 2.1"},
        ]
    }
    mock_http = _mock_httpx_get(payload)
    with (
        patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]),
        patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_http),
    ):
        res = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)

    assert res.status_code == 200, res.text
    call_kwargs = mock_http.get.call_args.kwargs
    req_headers = call_kwargs["headers"]
    assert req_headers["x-api-key"] == "sk-ant-secret-key"
    assert "anthropic-version" in req_headers

    by_id = {m["model_name"]: m for m in res.json()["models"]}
    assert by_id["claude-sonnet-4-20250514"]["is_free"] is False
    assert by_id["claude-sonnet-4-20250514"]["supports_text"] is True
    assert by_id["claude-sonnet-4-20250514"]["supports_vision"] is True
    assert by_id["claude-3-5-haiku-latest"]["is_free"] is False
    assert by_id["claude-3-5-haiku-latest"]["supports_vision"] is True
    assert by_id["claude-2.1"]["supports_vision"] is False


def test_discover_models_marks_already_registered(discovery_client):
    """Marks already_registered=True when model_name already exists in provider.models."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]

    provider = _seed_provider(
        db, "Groq Reg", SharedAIProtocol.OPENAI, "https://api.groq.com/openai/v1"
    )
    db.add(
        SharedAIModel(
            provider_id=provider.id,
            model_name="llama-3.3-70b-versatile",
            display_name="Llama 3.3 70B",
        )
    )
    db.commit()

    mock_http = _mock_httpx_get(
        {"data": [{"id": "llama-3.3-70b-versatile"}, {"id": "whisper-large-v3"}]}
    )
    with (
        patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]),
        patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_http),
    ):
        res = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)

    assert res.status_code == 200
    by_id = {m["model_name"]: m for m in res.json()["models"]}
    assert by_id["llama-3.3-70b-versatile"]["already_registered"] is True
    assert by_id["whisper-large-v3"]["already_registered"] is False


def test_discover_models_upstream_error_sanitization(discovery_client):
    """Upstream 401/429/timeout/exception returns clean Indonesian error without leaking keys or internals."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]
    secret_key = "sk-super-secret-leak-check-999"

    provider = _seed_provider(
        db, "Err OpenAI", SharedAIProtocol.OPENAI, "https://api.openai.com/v1", raw_key=secret_key
    )

    with patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]):
        # 401
        mock_401 = _mock_httpx_get({"error": f"bad key {secret_key}"}, status_code=401)
        with patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_401):
            r401 = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)
        assert r401.status_code in (400, 502)
        assert secret_key not in r401.text

        # 429
        mock_429 = _mock_httpx_get({"error": "rate limit"}, status_code=429)
        with patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_429):
            r429 = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)
        assert r429.status_code in (400, 429, 502)
        assert secret_key not in r429.text

        # Timeout
        mock_to = MagicMock()
        mock_to.__enter__.return_value = mock_to
        mock_to.__exit__.return_value = False
        mock_to.get.side_effect = httpx.ReadTimeout(f"timeout with {secret_key} at 10.0.0.99")
        with patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_to):
            rto = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)
        assert rto.status_code in (400, 502, 504)
        assert secret_key not in rto.text
        assert "10.0.0.99" not in rto.text

        # Generic RuntimeError
        mock_exc = MagicMock()
        mock_exc.__enter__.return_value = mock_exc
        mock_exc.__exit__.return_value = False
        mock_exc.get.side_effect = RuntimeError(f"boom {secret_key} at 10.0.0.88")
        with patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_exc):
            rexc = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)
        assert rexc.status_code in (400, 502)
        assert secret_key not in rexc.text
        assert "10.0.0.88" not in rexc.text
        assert "RuntimeError" not in rexc.text


def test_batch_create_models_atomic_dedup_max_50_and_audit(discovery_client):
    """Batch create saves new models atomically, skips existing/duplicates, enforces max 50, and audits."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]

    provider = _seed_provider(
        db, "Batch Provider", SharedAIProtocol.OPENAI, "https://api.groq.com/openai/v1"
    )
    db.add(
        SharedAIModel(
            provider_id=provider.id,
            model_name="llama-3.3-70b-versatile",
            display_name="Existing Llama",
        )
    )
    db.commit()

    # Max 50 validation
    too_many = [
        {"model_name": f"m-{i}", "display_name": f"Model {i}"} for i in range(51)
    ]
    res_51 = client.post(
        f"/api/v1/admin/providers/{provider.id}/models/batch",
        headers=headers,
        json={"models": too_many},
    )
    assert res_51.status_code == 422

    res_empty = client.post(
        f"/api/v1/admin/providers/{provider.id}/models/batch",
        headers=headers,
        json={"models": []},
    )
    assert res_empty.status_code == 422

    # Batch create with existing + duplicate-in-payload + 2 new models
    batch_payload = {
        "models": [
            {
                "model_name": "LLAMA-3.3-70B-VERSATILE",
                "display_name": "Dup Existing",
                "supports_text": True,
                "supports_vision": False,
                "supports_audio": False,
            },
            {
                "model_name": "whisper-large-v3",
                "display_name": "Whisper Large V3",
                "supports_text": False,
                "supports_vision": False,
                "supports_audio": True,
                "priority": 50,
            },
            {
                "model_name": "whisper-large-v3",
                "display_name": "Whisper Dup In Batch",
                "supports_text": False,
                "supports_vision": False,
                "supports_audio": True,
            },
            {
                "model_name": "meta-llama/llama-4-scout-17b-16e-instruct",
                "display_name": "Llama 4 Scout",
                "supports_text": True,
                "supports_vision": True,
                "supports_audio": False,
                "priority": 20,
            },
        ]
    }
    res = client.post(
        f"/api/v1/admin/providers/{provider.id}/models/batch",
        headers=headers,
        json=batch_payload,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert len(body["created"]) == 2
    assert {m["model_name"] for m in body["created"]} == {
        "whisper-large-v3",
        "meta-llama/llama-4-scout-17b-16e-instruct",
    }
    assert body["skipped_existing"] == ["LLAMA-3.3-70B-VERSATILE", "whisper-large-v3"]

    db_models = db.query(SharedAIModel).filter_by(provider_id=provider.id).all()
    assert len(db_models) == 3

    audit = db.query(AdminAuditLog).filter_by(action="BATCH_CREATE_MODELS").first()
    assert audit is not None
    assert audit.target_id == str(provider.id)


def test_resolve_test_key_prioritizes_non_cooldown_enabled_keys(discovery_client):
    """When key_id is omitted, _resolve_test_key prefers enabled keys not in cooldown."""
    client = discovery_client["client"]
    db = discovery_client["db"]
    headers = discovery_client["admin_headers"]

    now = datetime.now(timezone.utc)
    provider = SharedAIProvider(
        name="Cooldown Priority",
        protocol=SharedAIProtocol.OPENAI,
        base_url="https://api.openai.com/v1",
        priority=10,
    )
    db.add(provider)
    db.flush()

    disabled_key = SharedAIKey(
        provider_id=provider.id,
        label="Disabled Oldest",
        encrypted_key=encrypt_key("sk-disabled-oldest-0001"),
        key_hint="...0001",
        is_enabled=False,
        created_at=now - timedelta(hours=3),
    )
    cooldown_key = SharedAIKey(
        provider_id=provider.id,
        label="Cooldown Older",
        encrypted_key=encrypt_key("sk-cooldown-older-0002"),
        key_hint="...0002",
        is_enabled=True,
        cooldown_until=now + timedelta(minutes=10),
        created_at=now - timedelta(hours=2),
    )
    healthy_key = SharedAIKey(
        provider_id=provider.id,
        label="Healthy Newer",
        encrypted_key=encrypt_key("sk-healthy-newer-0003"),
        key_hint="...0003",
        is_enabled=True,
        cooldown_until=None,
        created_at=now - timedelta(hours=1),
    )
    db.add_all([disabled_key, cooldown_key, healthy_key])
    db.commit()

    mock_http = _mock_httpx_get({"data": [{"id": "gpt-4o-mini"}]})
    with (
        patch("rezekify.agent.providers.base.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]),
        patch("rezekify.services.model_discovery.httpx.Client", return_value=mock_http),
    ):
        res = client.post(f"/api/v1/admin/providers/{provider.id}/discover-models", headers=headers)

    assert res.status_code == 200, res.text
    auth_header = mock_http.get.call_args.kwargs["headers"]["Authorization"]
    assert auth_header == "Bearer sk-healthy-newer-0003"
