"""Typed errors, config, and shared helpers for BYOK protocol adapters."""

import ipaddress
import json
import re
import socket
from dataclasses import dataclass
from typing import Any, Dict
from urllib.parse import urlparse


class CapabilityUnsupported(Exception):
    """Raised when a protocol/endpoint does not support a requested modality."""


class UnsupportedAudioFormat(CapabilityUnsupported):
    """Raised when the recording container is not accepted by the model's audio input."""


class ProviderTimeoutError(Exception):
    """Raised when a BYOK endpoint times out or returns 502/503/504."""


class ProviderError(Exception):
    """Raised on non-auth/rate HTTP errors from a BYOK endpoint."""

    def __init__(self, status_code: int, message: str = ""):
        super().__init__(f"HTTP {status_code}: {message}")
        self.status_code = status_code
        self.message = message


class AuthError(Exception):
    """Raised on HTTP 401 from a BYOK endpoint."""


class RateLimitError(Exception):
    """Raised on HTTP 429 from a BYOK endpoint."""


class ContextOverflowError(Exception):
    """Raised when an LLM provider rejects a prompt for exceeding context/token limits."""


_CONTEXT_OVERFLOW_MARKERS = (
    "context_length_exceeded",
    "maximum context length",
    "context length",
    "context window",
    "prompt is too long",
    "too many tokens",
    "token limit",
    "reduce the length",
    "exceeds the maximum",
    "input token count",
)

_VISION_UNSUPPORTED_MARKERS = (
    "vision",
    "image",
    "multimodal",
    "does not support image",
    "not support image",
    "image_url",
)


def is_context_overflow_message(text: str) -> bool:
    """Returns True when an error payload/message indicates LLM context/token limit overflow."""
    lower = (text or "").lower()
    return any(marker in lower for marker in _CONTEXT_OVERFLOW_MARKERS)


def raise_for_provider_http_error(resp: Any, model: str) -> None:
    """Maps HTTP error responses from OpenAI/Anthropic-compatible endpoints to typed exceptions."""
    if resp.status_code == 401:
        raise AuthError(f"401 Unauthorized: {resp.text[:300]}")
    if resp.status_code == 429:
        raise RateLimitError(f"429 Too Many Requests: {resp.text[:300]}")
    if resp.status_code in (502, 503, 504):
        raise ProviderTimeoutError(
            f"HTTP {resp.status_code} Gateway Timeout / Service Unavailable"
        )
    if resp.status_code == 413:
        raise ContextOverflowError(resp.text or "HTTP 413 Payload Too Large")
    if resp.status_code == 400:
        if is_context_overflow_message(resp.text):
            raise ContextOverflowError(resp.text)
        err_text = resp.text.lower()
        if any(phrase in err_text for phrase in _VISION_UNSUPPORTED_MARKERS):
            raise CapabilityUnsupported(
                f"Model '{model}' tidak mendukung input gambar/vision."
            )
        raise ProviderError(status_code=400, message=resp.text)
    if resp.status_code >= 400:
        raise ProviderError(status_code=resp.status_code, message=resp.text)


@dataclass
class BYOKConfig:
    protocol: str  # "OPENAI" | "ANTHROPIC"
    base_url: str
    model: str
    api_key: str
    # Explicit audio capability: "multimodal" (audio via chat completion),
    # "transcription" (dedicated /audio/transcriptions endpoint), or None
    # when unknown. Adapters must fail explicitly on unknown, never guess.
    audio_mode: str | None = None


def extract_json(text: str) -> Dict[str, Any]:
    """Extracts the first JSON object from an LLM response.

    Mirrors ReActAgent._clean_json_response so BYOK adapters return the same shape.
    """
    text = (text or "").strip()
    match = re.search(r"\{.*\}", text, re.DOTALL)
    if match:
        text = match.group(0)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return {"action": "unknown", "raw": text}


def validate_base_url(base_url: str, *, resolve: bool = False) -> str:
    """Validates an https base_url and blocks SSRF-prone hosts.

    Always: require https scheme and a host; block private/loopback/link-local/
    reserved/multicast IP literals. When resolve=True (request time only, never
    inside Pydantic validation), also DNS-resolve hostnames and apply the same block.
    Returns the trimmed url with any trailing slash removed. Raises ValueError.
    """
    raw = (base_url or "").strip()
    parsed = urlparse(raw)
    if parsed.scheme != "https":
        raise ValueError("base_url harus menggunakan skema https://")
    host = parsed.hostname
    if not host:
        raise ValueError("base_url tidak memiliki host yang valid.")

    host_lower = host.lower()
    if host_lower == "localhost" or host_lower.endswith(".localhost"):
        raise ValueError("base_url menunjuk ke alamat privat/loopback yang tidak diizinkan.")

    candidates = []
    try:
        candidates = [ipaddress.ip_address(host)]
    except ValueError:
        if resolve:
            try:
                infos = socket.getaddrinfo(host, None)
            except socket.gaierror as e:
                raise ValueError(f"Host base_url tidak dapat diresolusi: {host}") from e
            candidates = [ipaddress.ip_address(info[4][0]) for info in infos]

    for ip in candidates:
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
        ):
            raise ValueError("base_url menunjuk ke alamat privat/loopback yang tidak diizinkan.")

    return raw.rstrip("/")


def get_adapter(config: BYOKConfig):
    """Returns the protocol adapter instance for the given config."""
    if config.protocol == "OPENAI":
        from rezekify.agent.providers.openai_compatible import OpenAICompatibleAdapter

        return OpenAICompatibleAdapter(config)
    if config.protocol == "ANTHROPIC":
        from rezekify.agent.providers.anthropic_compatible import AnthropicCompatibleAdapter

        return AnthropicCompatibleAdapter(config)
    raise ValueError(f"Protokol AI tidak dikenal: {config.protocol}")
