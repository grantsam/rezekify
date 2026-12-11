from unittest.mock import patch

import httpx
import pytest

from rezekify.agent.providers.anthropic_compatible import AnthropicCompatibleAdapter
from rezekify.agent.providers.base import (
    AuthError,
    BYOKConfig,
    CapabilityUnsupported,
    ProviderError,
    RateLimitError,
)


def _cfg(model="claude-3-5-sonnet-latest", **kwargs):
    return BYOKConfig(
        protocol="ANTHROPIC",
        base_url="https://api.anthropic.com",
        model=model,
        api_key="sk-ant",
        **kwargs,
    )


def _msg_response(payload_text: str, status_code: int = 200):
    body = {"content": [{"type": "text", "text": payload_text}]}
    return httpx.Response(
        status_code=status_code,
        json=body,
        request=httpx.Request("POST", "https://api.anthropic.com/v1/messages"),
    )


def test_process_input_text_returns_parsed_json():
    adapter = AnthropicCompatibleAdapter(_cfg())
    captured = {}

    def _fake_post(self, url, **kwargs):
        captured["url"] = url
        captured["json"] = kwargs.get("json")
        captured["headers"] = kwargs.get("headers")
        return _msg_response('{"action":"income","amount":500000}')

    with patch("httpx.Client.post", new=_fake_post):
        out = adapter.process_input("gaji masuk 500rb")
    assert out == {"action": "income", "amount": 500000}
    assert captured["url"].endswith("/v1/messages")
    assert captured["headers"]["anthropic-version"]
    assert captured["json"]["system"]


def test_process_input_vision_sends_image_block():
    adapter = AnthropicCompatibleAdapter(_cfg())
    captured = {}

    def _fake_post(self, url, **kwargs):
        captured["json"] = kwargs.get("json")
        return _msg_response('{"action":"expense","amount":9000}')

    with patch("httpx.Client.post", new=_fake_post):
        adapter.process_input("struk", image_bytes=b"img", mime_type="image/png")
    blocks = captured["json"]["messages"][0]["content"]
    assert any(b.get("type") == "image" and b["source"]["media_type"] == "image/png" for b in blocks)


def test_process_input_maps_401_and_429():
    adapter = AnthropicCompatibleAdapter(_cfg())
    with patch("httpx.Client.post", return_value=_msg_response("no", status_code=401)):
        with pytest.raises(AuthError):
            adapter.process_input("halo")
    with patch("httpx.Client.post", return_value=_msg_response("no", status_code=429)):
        with pytest.raises(RateLimitError):
            adapter.process_input("halo")


def test_process_audio_raises_capability_unsupported():
    adapter = AnthropicCompatibleAdapter(_cfg())
    with pytest.raises(CapabilityUnsupported):
        adapter.process_audio(b"audio", mime_type="audio/webm")


def test_ping_invokes_process_input():
    adapter = AnthropicCompatibleAdapter(_cfg())
    with patch.object(adapter, "process_input", return_value={"ok": True}) as mock_process:
        adapter.ping()
        mock_process.assert_called_once_with("ping")


def test_process_input_custom_system_prompt():
    adapter = AnthropicCompatibleAdapter(_cfg())
    captured = {}

    def _fake_post(self, url, **kwargs):
        captured["json"] = kwargs.get("json")
        return _msg_response('{"action":"income","amount":100000}')

    with patch("httpx.Client.post", new=_fake_post):
        adapter.process_input("gaji", system_prompt="Custom Anthropic Cognitive Prompt")

    assert captured["json"]["system"] == "Custom Anthropic Cognitive Prompt"



def test_process_audio_multimodal_sends_input_audio_block():
    import base64

    adapter = AnthropicCompatibleAdapter(_cfg(model="omni-model", audio_mode="multimodal"))
    calls = []

    def _fake_post(self, url, **kwargs):
        calls.append((url, kwargs))
        return _msg_response(
            '{"transcription":"beli kopi 18 ribu pakai tunai","action":"expense",'
            '"amount":18000,"account_name":"Tunai","category_name":"Makanan"}'
        )

    with patch("httpx.Client.post", new=_fake_post):
        out = adapter.process_audio(b"voice-bytes", mime_type="audio/webm")
    assert len(calls) == 1
    url, kwargs = calls[0]
    assert url.endswith("/v1/messages")
    assert kwargs["headers"]["x-api-key"] == "sk-ant"
    assert kwargs["headers"]["anthropic-version"]
    payload = kwargs["json"]
    assert payload["model"] == "omni-model"
    assert "transcription" in payload["system"]
    blocks = payload["messages"][0]["content"]
    audio_block = next(b for b in blocks if b.get("type") == "input_audio")
    assert audio_block["input_audio"]["data"] == base64.b64encode(b"voice-bytes").decode()
    assert audio_block["input_audio"]["format"] == "webm"
    assert any(b.get("type") == "text" for b in blocks)
    assert out["transcription"] == "beli kopi 18 ribu pakai tunai"
    assert out["action"] == "expense"
    assert out["account_name"] == "Tunai"


def test_process_audio_without_audio_mode_fails_without_http():
    adapter = AnthropicCompatibleAdapter(_cfg())
    with patch("httpx.Client.post") as mock_post:
        with pytest.raises(CapabilityUnsupported) as exc_info:
            adapter.process_audio(b"audio", mime_type="audio/webm")
    assert mock_post.call_count == 0
    assert "audio_mode" in str(exc_info.value)


def test_process_audio_transcription_mode_fails_without_http():
    adapter = AnthropicCompatibleAdapter(_cfg(audio_mode="transcription"))
    with patch("httpx.Client.post") as mock_post:
        with pytest.raises(CapabilityUnsupported):
            adapter.process_audio(b"audio", mime_type="audio/webm")
    assert mock_post.call_count == 0


def test_process_audio_gateway_400_error_is_logged_and_raised():
    adapter = AnthropicCompatibleAdapter(_cfg(model="omni-model", audio_mode="multimodal"))
    err = httpx.Response(
        status_code=400,
        text='{"error":{"message":"audio blocks not supported"}}',
        request=httpx.Request("POST", "https://api.anthropic.com/v1/messages"),
    )
    with patch("httpx.Client.post", return_value=err), patch(
        "rezekify.agent.providers.anthropic_compatible.logger"
    ) as mock_logger:
        with pytest.raises(ProviderError) as exc_info:
            adapter.process_audio(b"audio", mime_type="audio/webm")
    assert exc_info.value.status_code == 400
    assert "audio blocks not supported" in exc_info.value.message
    log_args = mock_logger.warning.call_args[0]
    assert 400 in log_args
    assert any("audio blocks not supported" in str(a) for a in log_args)
