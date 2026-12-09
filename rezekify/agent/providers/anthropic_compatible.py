"""Anthropic-compatible (Messages API) BYOK adapter."""

import base64
from typing import Any, Dict, Optional

import httpx

from rezekify.agent.providers.base import (
    BYOKConfig,
    CapabilityUnsupported,
    ProviderTimeoutError,
    extract_json,
    raise_for_provider_http_error,
)

_ANTHROPIC_VERSION = "2023-06-01"
_MAX_TOKENS = 1024


class AnthropicCompatibleAdapter:
    """Talks to any Anthropic-compatible /v1/messages endpoint."""

    def __init__(self, config: BYOKConfig, timeout: float = 20.0):
        self.config = config
        self.timeout = timeout

    def _headers(self) -> Dict[str, str]:
        return {
            "x-api-key": self.config.api_key,
            "anthropic-version": _ANTHROPIC_VERSION,
            "content-type": "application/json",
        }

    def _raise_for_http_error(self, resp: httpx.Response) -> None:
        raise_for_provider_http_error(resp, self.config.model)

    def process_input(
        self,
        text: str,
        image_bytes: Optional[bytes] = None,
        mime_type: str = "image/jpeg",
        system_prompt: Optional[str] = None,
    ) -> Dict[str, Any]:
        from rezekify.agent.runtime import SYSTEM_PROMPT

        sys_prompt = system_prompt or SYSTEM_PROMPT

        content = []
        if image_bytes:
            b64 = base64.b64encode(image_bytes).decode("utf-8")
            content.append(
                {"type": "image", "source": {"type": "base64", "media_type": mime_type, "data": b64}}
            )
        content.append({"type": "text", "text": text or "Ekstrak informasi transaksi dari struk belanja ini."})

        payload = {
            "model": self.config.model,
            "max_tokens": _MAX_TOKENS,
            "system": sys_prompt,
            "messages": [{"role": "user", "content": content}],
        }
        try:
            with httpx.Client(timeout=self.timeout) as client:
                resp = client.post(
                    f"{self.config.base_url}/v1/messages",
                    json=payload,
                    headers=self._headers(),
                )
                self._raise_for_http_error(resp)
                resp.raise_for_status()
                blocks = resp.json().get("content", [])
                text_out = "".join(b.get("text", "") for b in blocks if b.get("type") == "text")
                return extract_json(text_out)
        except httpx.TimeoutException as e:
            raise ProviderTimeoutError("Koneksi ke endpoint AI kustom mengalami timeout.") from e

    def process_audio(
        self,
        audio_bytes: bytes,
        mime_type: str = "audio/webm",
        text_context: Optional[str] = None,
    ) -> Dict[str, Any]:
        raise CapabilityUnsupported(
            "Protokol Anthropic tidak mendukung transkripsi audio. Gunakan input teks atau gambar."
        )

    def ping(self) -> None:
        self.process_input("ping")
