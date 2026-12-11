"""Anthropic-compatible (Messages API) BYOK adapter."""

import base64
import logging
from typing import Any, Dict, List, Optional

import httpx

from rezekify.agent.providers.base import (
    BYOKConfig,
    CapabilityUnsupported,
    ProviderTimeoutError,
    extract_json,
    raise_for_provider_http_error,
)
from rezekify.services.media_security import audio_extension_for_mime

logger = logging.getLogger(__name__)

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
        if resp.status_code >= 400:
            # Honest provider errors: status + original message in the log
            # (never headers/key), then mapped to a typed exception.
            logger.warning(
                "BYOK provider error model=%s status=%s body=%s",
                self.config.model,
                resp.status_code,
                (resp.text or "")[:500],
            )
        raise_for_provider_http_error(resp, self.config.model)

    def _post_messages(self, system_prompt: str, content: List[Dict[str, Any]]) -> Dict[str, Any]:
        """POSTs /v1/messages and parses the JSON extraction result."""
        payload = {
            "model": self.config.model,
            "max_tokens": _MAX_TOKENS,
            "system": system_prompt,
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

    def process_input(
        self,
        text: str,
        image_bytes: Optional[bytes] = None,
        mime_type: str = "image/jpeg",
        system_prompt: Optional[str] = None,
    ) -> Dict[str, Any]:
        from rezekify.agent.runtime import SYSTEM_PROMPT

        content: List[Dict[str, Any]] = []
        if image_bytes:
            b64 = base64.b64encode(image_bytes).decode("utf-8")
            content.append(
                {"type": "image", "source": {"type": "base64", "media_type": mime_type, "data": b64}}
            )
        content.append({"type": "text", "text": text or "Ekstrak informasi transaksi dari struk belanja ini."})
        return self._post_messages(system_prompt or SYSTEM_PROMPT, content)

    def process_audio(
        self,
        audio_bytes: bytes,
        mime_type: str = "audio/webm",
        text_context: Optional[str] = None,
    ) -> Dict[str, Any]:
        # Anthropic Messages defines no standard audio block. Only an
        # explicit multimodal capability (BYOK audio_mode or shared model
        # supports_text+supports_audio) may use the input_audio extension
        # block some gateways accept; anything else fails explicitly.
        if self.config.audio_mode != "multimodal":
            raise CapabilityUnsupported(
                "Protokol Anthropic tidak memiliki blok audio standar, jadi audio "
                "tidak diproses agar tidak diabaikan diam-diam. Aktifkan audio_mode "
                "'multimodal' hanya untuk gateway yang menerima blok ekstensi "
                "input_audio, atau gunakan protokol OpenAI-compatible untuk suara."
            )
        return self._process_audio_multimodal(audio_bytes, mime_type, text_context)

    def _process_audio_multimodal(
        self, audio_bytes: bytes, mime_type: str, text_context: Optional[str]
    ) -> Dict[str, Any]:
        """Sends audio as an input_audio extension block on /v1/messages."""
        from rezekify.agent.runtime import AUDIO_SYSTEM_PROMPT

        norm_mime = (mime_type or "").split(";", 1)[0].strip().lower() or "audio/ogg"
        audio_format = audio_extension_for_mime(norm_mime).lstrip(".")
        prompt = "Ekstrak transaksi dari rekaman suara ini."
        if text_context:
            prompt += f" Catatan teks tambahan: {text_context}"
        content = [
            {
                "type": "input_audio",
                "input_audio": {
                    "data": base64.b64encode(audio_bytes).decode("utf-8"),
                    "format": audio_format,
                },
            },
            {"type": "text", "text": prompt},
        ]
        result = self._post_messages(AUDIO_SYSTEM_PROMPT, content)
        result.setdefault("transcription", "")
        return result

    def ping(self) -> None:
        self.process_input("ping")
