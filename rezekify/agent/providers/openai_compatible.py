"""OpenAI-compatible BYOK adapter: chat/completions (text, vision, multimodal
audio) plus the dedicated audio/transcriptions endpoint for STT providers."""

import base64
import logging
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

import httpx

from rezekify.agent.providers.base import (
    BYOKConfig,
    CapabilityUnsupported,
    ProviderTimeoutError,
    UnsupportedAudioFormat,
    extract_json,
    raise_for_provider_http_error,
)
from rezekify.services.media_security import audio_extension_for_mime

logger = logging.getLogger(__name__)

# Hosts with a known, explicit audio capability. OpenRouter has no
# /audio/transcriptions endpoint; audio goes to the multimodal model via
# chat/completions input_audio. Groq and OpenAI serve a dedicated
# transcription endpoint (Whisper), which stays the path for them.
_MULTIMODAL_AUDIO_HOSTS = ("openrouter.ai",)

# Documented input_audio formats for chat-completions multimodal providers
# (OpenRouter: aiff/aac/ogg/flac/m4a/pcm16/pcm24 plus wav/mp3). Browser
# MediaRecorder produces webm/opus, which upstream providers reject with
# 400; the web client converts recordings to WAV before upload.
_MULTIMODAL_AUDIO_FORMATS = frozenset(
    {"wav", "mp3", "flac", "ogg", "aac", "m4a", "aiff", "pcm16", "pcm24"}
)
_TRANSCRIPTION_HOSTS = ("api.groq.com", "api.openai.com")


def _resolve_transcribe_model(base_url: str, model: str) -> str:
    """Selects STT model: explicit whisper/transcribe model, Groq turbo, or whisper-1."""
    lower_model = (model or "").lower()
    if "whisper" in lower_model or "transcribe" in lower_model:
        return model
    if "groq.com" in (base_url or "").lower():
        return "whisper-large-v3-turbo"
    return "whisper-1"


def resolve_audio_mode(config: BYOKConfig) -> Optional[str]:
    """Returns "multimodal", "transcription", or None when capability is unknown.

    Explicit config wins, then known provider hosts, then an explicit
    whisper/transcribe model name. Anything else is unknown: callers must
    fail explicitly instead of guessing an endpoint.
    """
    if config.audio_mode in ("multimodal", "transcription"):
        return config.audio_mode
    host = (urlparse(config.base_url or "").hostname or "").lower()
    if any(host == h or host.endswith(f".{h}") for h in _MULTIMODAL_AUDIO_HOSTS):
        return "multimodal"
    lower_model = (config.model or "").lower()
    if "whisper" in lower_model or "transcribe" in lower_model:
        return "transcription"
    if any(host == h or host.endswith(f".{h}") for h in _TRANSCRIPTION_HOSTS):
        return "transcription"
    return None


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

    def _post_chat(
        self,
        messages: List[Dict[str, Any]],
        timeout: Optional[float] = None,
        extra: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """POSTs chat/completions and parses the JSON extraction result."""
        payload: Dict[str, Any] = {
            "model": self.config.model,
            "messages": messages,
            "temperature": 0.1,
        }
        if extra:
            payload.update(extra)
        try:
            with httpx.Client(timeout=timeout or self.timeout) as client:
                resp = client.post(
                    f"{self.config.base_url}/chat/completions",
                    json=payload,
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
        return self._post_chat(messages)

    def process_audio(
        self,
        audio_bytes: bytes,
        mime_type: str = "audio/webm",
        text_context: Optional[str] = None,
    ) -> Dict[str, Any]:
        mode = resolve_audio_mode(self.config)
        if mode == "multimodal":
            return self._process_audio_multimodal(audio_bytes, mime_type, text_context)
        if mode == "transcription":
            return self._process_audio_transcription(audio_bytes, mime_type, text_context)
        raise CapabilityUnsupported(
            f"Kapabilitas audio model '{self.config.model}' pada endpoint "
            f"'{self.config.base_url}' tidak diketahui: tidak jelas apakah model "
            "menerima audio lewat chat completion atau provider melayani endpoint "
            "transkripsi. Audio tidak diproses agar tidak diabaikan diam-diam."
        )

    def _process_audio_multimodal(
        self, audio_bytes: bytes, mime_type: str, text_context: Optional[str]
    ) -> Dict[str, Any]:
        """Sends audio as input_audio on chat/completions, same pipeline as receipts."""
        from rezekify.agent.runtime import AUDIO_SYSTEM_PROMPT

        norm_mime = (mime_type or "").split(";", 1)[0].strip().lower() or "audio/ogg"
        audio_format = audio_extension_for_mime(norm_mime).lstrip(".")
        if audio_format not in _MULTIMODAL_AUDIO_FORMATS:
            raise UnsupportedAudioFormat(
                f"Format audio '{audio_format}' tidak didukung input_audio "
                f"model '{self.config.model}': gunakan WAV/MP3/OGG. Audio "
                "tidak dikirim agar tidak ditolak provider sebagai error generik."
            )
        prompt = "Ekstrak transaksi dari rekaman suara ini."
        if text_context:
            prompt += f" Catatan teks tambahan: {text_context}"
        user_content = [
            {"type": "text", "text": prompt},
            {
                "type": "input_audio",
                "input_audio": {
                    "data": base64.b64encode(audio_bytes).decode("utf-8"),
                    "format": audio_format,
                },
            },
        ]
        messages = [
            {"role": "system", "content": AUDIO_SYSTEM_PROMPT},
            {"role": "user", "content": user_content},
        ]
        host = (urlparse(self.config.base_url or "").hostname or "").lower()
        extra = None
        if host == "openrouter.ai" or host.endswith(".openrouter.ai"):
            # Free reasoning models default to max effort and huge output caps;
            # an uncapped request inflates the provider credit estimate (402)
            # and latency. Extraction needs neither.
            extra = {
                "reasoning": {"effort": "low", "exclude": True},
                "max_tokens": 2048,
            }
        result = self._post_chat(messages, timeout=max(self.timeout, 60.0), extra=extra)
        result.setdefault("transcription", "")
        return result

    def _process_audio_transcription(
        self, audio_bytes: bytes, mime_type: str, text_context: Optional[str]
    ) -> Dict[str, Any]:
        """Legacy STT path for providers serving /audio/transcriptions (Groq Whisper, OpenAI)."""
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
