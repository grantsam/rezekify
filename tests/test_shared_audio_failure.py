"""Shared audio: unknown-host models default to input_audio; failures carry a named reason."""

import asyncio
import json
from unittest.mock import patch

import httpx
import pytest

from rezekify.agent.orchestrator import AgentOrchestrator
from rezekify.agent.runtime import ReActAgent
from rezekify.db.models import SharedAIProtocol
from rezekify.services.shared_ai import resolve_shared_execution_plan
from tests.test_shared_ai_router import (
    _add_key,
    _add_model,
    _create_provider,
    _seed_user_with_account,
)

WAV = b"RIFF\x00\x00\x00\x00WAVEfmt "
RAW_KEY = "sk-secret-audio-9999"


def _seed(db, *, base_url="https://llm.unknown-host.example/v1", model="muse-amber-1.1"):
    prov = _create_provider(
        db, name="Muse", protocol=SharedAIProtocol.OPENAI, priority=1, base_url=base_url
    )
    _add_key(db, prov, label="k", raw_key=RAW_KEY)
    _add_model(
        db, prov, model_name=model, display_name="Muse Amber 1.1", supports_audio=True
    )
    db.commit()
    return resolve_shared_execution_plan(db, modality="audio")


def _chat_ok(captured):
    def fake_post(self, url, **kwargs):
        captured.append((str(url), kwargs.get("json")))
        req = httpx.Request("POST", str(url))
        content = json.dumps({"action": "unknown", "transcription": "beli bakso 15rb"})
        body = {"choices": [{"message": {"content": content}}]}
        return httpx.Response(200, json=body, request=req)

    return fake_post


def _status(code):
    def fake_post(self, url, **kwargs):
        req = httpx.Request("POST", str(url))
        return httpx.Response(code, text="boom " + RAW_KEY, request=req)

    return fake_post


def test_unknown_host_audio_model_sends_input_audio(db_session):
    """T1/T2: admin-declared audio model on an unknown host goes out as input_audio."""
    candidates = _seed(db_session)
    captured: list = []
    with patch("httpx.Client.post", new=_chat_ok(captured)):
        res = ReActAgent().execute_shared_audio(db_session, candidates, WAV, "audio/wav")
    assert res["transcription"] == "beli bakso 15rb"
    url, payload = captured[0]
    assert url.endswith("/chat/completions")
    assert payload["messages"][1]["content"][1]["type"] == "input_audio"


def test_unknown_host_audio_model_async(db_session):
    candidates = _seed(db_session)
    captured: list = []
    with patch("httpx.Client.post", new=_chat_ok(captured)):
        res = asyncio.run(
            ReActAgent().aexecute_shared_audio(db_session, candidates, WAV, "audio/wav")
        )
    assert res["transcription"] == "beli bakso 15rb"
    assert captured[0][1]["messages"][1]["content"][1]["type"] == "input_audio"


def test_whisper_model_on_unknown_host_stays_transcription(db_session):
    candidates = _seed(db_session, model="whisper-large-v3")
    urls: list[str] = []

    def fake_post(self, url, **kwargs):
        urls.append(str(url))
        req = httpx.Request("POST", str(url))
        if "/audio/transcriptions" in str(url):
            return httpx.Response(200, json={"text": ""}, request=req)
        return httpx.Response(500, text="x", request=req)

    with patch("httpx.Client.post", new=fake_post):
        ReActAgent().execute_shared_audio(db_session, candidates, WAV, "audio/wav")
    assert urls and urls[0].endswith("/audio/transcriptions")


def test_unsupported_format_reason_and_reply(db_session):
    """T3: webm is rejected before upstream; reason is named and reply is specific."""
    candidates = _seed(db_session)
    res = ReActAgent().execute_shared_audio(
        db_session, candidates, b"\x1aE\xdf\xa3webm", "audio/webm", manual_selection=True
    )
    assert res["action"] == "shared_error"
    assert res["reason"] == "audio_unsupported_format"
    reply = AgentOrchestrator(db=db_session)._execute_action(
        _seed_user_with_account(db_session).id, res, ""
    )["reply"]
    assert "Format rekaman" in reply
    assert "tidak merespons" not in reply


def test_provider_error_reason_has_status_without_secret(db_session):
    candidates = _seed(db_session)
    with patch("httpx.Client.post", new=_status(400)):
        res = ReActAgent().execute_shared_audio(
            db_session, candidates, WAV, "audio/wav", manual_selection=True
        )
    assert res["reason"] == "provider_bad_request"
    assert "400" in res.get("detail", "")
    assert RAW_KEY not in json.dumps(res)


def test_empty_result_reason(db_session):
    candidates = _seed(db_session)

    def fake_post(self, url, **kwargs):
        req = httpx.Request("POST", str(url))
        content = json.dumps({"action": "unknown"})
        return httpx.Response(
            200, json={"choices": [{"message": {"content": content}}]}, request=req
        )

    with patch("httpx.Client.post", new=fake_post):
        res = ReActAgent().execute_shared_audio(db_session, candidates, WAV, "audio/wav")
    assert res["reason"] == "empty_result"


def test_capability_unsupported_reason_for_unknown_audio_mode(db_session):
    candidates = _seed(db_session)
    from rezekify.agent.providers.base import CapabilityUnsupported

    with patch(
        "rezekify.agent.providers.openai_compatible.OpenAICompatibleAdapter.process_audio",
        side_effect=CapabilityUnsupported("x"),
    ):
        res = ReActAgent().execute_shared_audio(db_session, candidates, WAV, "audio/wav")
    assert res["reason"] == "audio_capability_unsupported"


def test_auto_fallback_continues_to_next_candidate(db_session):
    """T4: first candidate fails (HTTP 500), second succeeds."""
    p1 = _create_provider(
        db_session, name="A", protocol=SharedAIProtocol.OPENAI, priority=1,
        base_url="https://a.unknown.example/v1",
    )
    p2 = _create_provider(
        db_session, name="B", protocol=SharedAIProtocol.OPENAI, priority=2,
        base_url="https://b.unknown.example/v1",
    )
    for p in (p1, p2):
        _add_key(db_session, p, label="k", raw_key=RAW_KEY)
        _add_model(db_session, p, model_name="m-" + p.name, display_name=p.name, supports_audio=True)
    db_session.commit()
    candidates = resolve_shared_execution_plan(db_session, modality="audio")
    captured: list = []
    ok = _chat_ok(captured)

    def fake_post(self, url, **kwargs):
        if "a.unknown" in str(url):
            return _status(500)(self, url, **kwargs)
        return ok(self, url, **kwargs)

    with patch("httpx.Client.post", new=fake_post):
        res = ReActAgent().execute_shared_audio(db_session, candidates, WAV, "audio/wav")
    assert res["transcription"] == "beli bakso 15rb"


@pytest.mark.parametrize(
    "reason", ["audio_unsupported_format", "audio_capability_unsupported", "empty_result"]
)
def test_orchestrator_maps_named_reasons(db_session, reason):
    user = _seed_user_with_account(db_session, email=f"{reason}@rezekify.id")
    entities = {"action": "shared_error", "reason": reason, "manual_selection": True}
    reply = AgentOrchestrator(db=db_session)._execute_action(user.id, entities, "")[
        "reply"
    ]
    assert "tidak merespons" not in reply
    assert "Anda" in reply


@pytest.mark.parametrize(
    "code,reason,fragment",
    [
        (400, "provider_bad_request", "permintaan"),
        (402, "provider_credit", "kredit"),
        (404, "provider_model_not_found", "model"),
        (429, "provider_rate_limit", "batas"),
    ],
)
def test_provider_status_named_reason_reply_and_last_error(db_session, code, reason, fragment):
    candidates = _seed(
        db_session,
        base_url="https://openrouter.ai/api/v1",
        model="meta/muse-ember-1.1:free",
    )

    def fake_post(self, url, **kwargs):
        req = httpx.Request("POST", str(url))
        body = {"error": {"message": f"upstream detail {code} " + RAW_KEY}}
        return httpx.Response(code, json=body, request=req)

    with patch("httpx.Client.post", new=fake_post):
        res = ReActAgent().execute_shared_audio(
            db_session, candidates, WAV, "audio/wav", manual_selection=True
        )
    assert res["reason"] == reason
    assert RAW_KEY not in json.dumps(res)
    reply = AgentOrchestrator(db=db_session)._execute_action(
        _seed_user_with_account(db_session, email=f"s{code}@rezekify.id").id, res, ""
    )["reply"]
    assert fragment in reply.lower()
    assert "tidak merespons atau mencapai batas layanan" not in reply
    from rezekify.db.models import SharedAIKey

    key = db_session.query(SharedAIKey).first()
    assert f"HTTP {code}" in (key.last_error or "")
    assert "upstream detail" in (key.last_error or "")
    assert RAW_KEY not in (key.last_error or "")


def test_provider_timeout_named_reason(db_session):
    candidates = _seed(db_session)

    def fake_post(self, url, **kwargs):
        raise httpx.ReadTimeout("slow", request=httpx.Request("POST", str(url)))

    with patch("httpx.Client.post", new=fake_post):
        res = ReActAgent().execute_shared_audio(
            db_session, candidates, WAV, "audio/wav", manual_selection=True
        )
    assert res["reason"] == "provider_timeout"


def test_openrouter_audio_payload_low_reasoning_and_longer_timeout(db_session):
    candidates = _seed(
        db_session,
        base_url="https://openrouter.ai/api/v1",
        model="meta/muse-ember-1.1:free",
    )
    captured: list = []
    ok = _chat_ok(captured)
    timeouts: list = []
    orig_init = httpx.Client.__init__

    def spy_init(self, *args, **kwargs):
        timeouts.append(kwargs.get("timeout"))
        return orig_init(self, *args, **kwargs)

    with patch("httpx.Client.post", new=ok), patch.object(httpx.Client, "__init__", spy_init):
        res = ReActAgent().execute_shared_audio(db_session, candidates, WAV, "audio/wav")
    assert res["transcription"] == "beli bakso 15rb"
    payload = captured[0][1]
    assert payload["reasoning"] == {"effort": "low", "exclude": True}
    assert payload["max_tokens"] >= 1024
    assert timeouts and max(t for t in timeouts if t) >= 60
