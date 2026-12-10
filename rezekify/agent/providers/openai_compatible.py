"""OpenAI-compatible chat/completions + audio/transcriptions BYOK adapter."""

import base64
from typing import Any, Dict, Optional

import httpx

from rezekify.agent.providers.base import (
    BYOKConfig,
    ProviderTimeoutError,
    extract_json,
    raise_for_provider_http_error,
)
from rezekify.services.media_security import audio_extension_for_mime

def _resolve_transcribe_model(base_url: str, model: str) -> str:
    """Selects STT model: explicit whisper/transcribe model, Groq turbo, or whisper-1."""
    lower_model = (model or "").lower()
    if "whisper" in lower_model or "transcribe" in lower_model:
        return model
    if "groq.com" in (base_url or "").lower():
        return "whisper-large-v3-turbo"
    return "whisper-1"


class OpenAICompatibleAdapter:
    """Talks to any OpenAI-compatible endpoint (OpenAI, OpenRouter, Groq, Gemini-compat, ...)."""

    def __init__(self, config: BYOKConfig, timeout: float = 20.0):
        self.config = config
        self.timeout = timeout

    def _headers(self) -> Dict[str, str]:
        return {
            "Authorization": f"Bearer {self.config.api_key}",
            "Content-Type": "application/json",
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

        if image_bytes:
            b64 = base64.b64encode(image_bytes).decode("utf-8")
            user_content: Any = [
                {"type": "text", "text": text or "Ekstrak informasi transaksi dari struk belanja ini."},
                {"type": "image_url", "image_url": {"url": f"data:{mime_type};base64,{b64}"}},
            ]
        else:
            user_content = text

        messages = [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_content},
        ]
        try:
            with httpx.Client(timeout=self.timeout) as client:
                resp = client.post(
                    f"{self.config.base_url}/chat/completions",
                    json={"model": self.config.model, "messages": messages, "temperature": 0.1},
                    headers=self._headers(),
                )
                self._raise_for_http_error(resp)
                resp.raise_for_status()
                choices = resp.json().get("choices", [])
                if not choices:
                    return {"action": "unknown", "raw": resp.text}
                content = choices[0].get("message", {}).get("content") or ""
                return extract_json(content)
        except httpx.TimeoutException as e:
            raise ProviderTimeoutError("Koneksi ke endpoint AI kustom mengalami timeout.") from e

    def process_audio(
        self,
        audio_bytes: bytes,
        mime_type: str = "audio/webm",
        text_context: Optional[str] = None,
    ) -> Dict[str, Any]:
        norm_mime = (mime_type or "").split(";", 1)[0].strip().lower() or "audio/ogg"
        filename = f"voice{audio_extension_for_mime(norm_mime)}"
        try:
            with httpx.Client(timeout=self.timeout) as client:
                resp = client.post(
                    f"{self.config.base_url}/audio/transcriptions",
                    files={"file": (filename, audio_bytes, norm_mime)},
                    data={"model": _resolve_transcribe_model(self.config.base_url, self.config.model)},
                    headers={"Authorization": f"Bearer {self.config.api_key}"},
                )
                self._raise_for_http_error(resp)
                resp.raise_for_status()
                transcription = (resp.json().get("text") or "").strip()
        except httpx.TimeoutException as e:
            raise ProviderTimeoutError("Koneksi ke endpoint AI kustom mengalami timeout.") from e

        combined = transcription
        if text_context:
            combined = f"{transcription} ({text_context})"
        if not combined.strip():
            return {"action": "unknown", "transcription": transcription}
        result = self.process_input(combined)
        result["transcription"] = transcription
        return result

    def ping(self) -> None:
        self.process_input("ping")
