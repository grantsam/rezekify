"""Live model discovery and capability/free-tier classification for Shared AI providers."""

from dataclasses import dataclass
import logging
from typing import Any, Dict, List, Optional, Sequence

import httpx

from rezekify.agent.providers.base import validate_base_url
from rezekify.db.models import SharedAIProtocol, SharedAIProvider

logger = logging.getLogger(__name__)

_DISCOVERY_TIMEOUT_SECONDS = 15.0
_ANTHROPIC_VERSION = "2023-06-01"
_VISION_TOKENS = (
    "vision",
    "llama-4",
    "scout",
    "maverick",
    "gpt-4o",
    "gpt-4.1",
    "gpt-4-turbo",
    "pixtral",
    "-vl",
    "vl-",
)
_GEMINI_FREE_PREFIXES = (
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-1.5-flash",
)


class ModelDiscoveryError(Exception):
    """Sanitized error raised when live model discovery fails."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@dataclass
class DiscoveredModelInfo:
    """Normalized model metadata returned by provider discovery."""

    model_name: str
    display_name: str
    is_free: Optional[bool]
    free_tier_label: str
    supports_text: bool
    supports_vision: bool
    supports_audio: bool
    context_length: Optional[int] = None


def _capabilities_from_modalities(
    input_modalities: Optional[Sequence[str]],
    modality_str: Optional[str],
) -> Optional[tuple[bool, bool, bool]]:
    if input_modalities:
        norm = {str(m).strip().lower() for m in input_modalities if str(m).strip()}
        if norm:
            return (
                "text" in norm,
                "image" in norm or "vision" in norm,
                "audio" in norm,
            )
    if modality_str:
        input_side = modality_str.split("->", 1)[0].lower()
        has_any = any(tok in input_side for tok in ("text", "image", "vision", "audio"))
        if has_any:
            return (
                "text" in input_side,
                "image" in input_side or "vision" in input_side,
                "audio" in input_side,
            )
    return None


def infer_model_capabilities(
    model_name: str,
    input_modalities: Optional[Sequence[str]] = None,
    modality_str: Optional[str] = None,
) -> tuple[bool, bool, bool]:
    """Infers (supports_text, supports_vision, supports_audio) from modalities or model name."""
    explicit = _capabilities_from_modalities(input_modalities, modality_str)
    if explicit is not None:
        return explicit

    lower = (model_name or "").strip().lower()
    if "whisper" in lower:
        return False, False, True
    if "tts" in lower or "orpheus" in lower:
        return False, False, False
    if lower.startswith("gemini") or "gemini-" in lower:
        if any(tok in lower for tok in ("imagen", "embedding", "veo")):
            return False, False, False
        if lower == "gemini-pro":
            return True, False, False
        if "pro-vision" in lower:
            return True, True, False
        return True, True, True
    if "claude-" in lower:
        has_vision = any(tok in lower for tok in ("claude-3", "claude-4", "sonnet-4", "opus-4", "haiku-4"))
        return True, has_vision, False
    has_vision = any(tok in lower for tok in _VISION_TOKENS)
    has_audio = "audio" in lower
    return True, has_vision, has_audio


def _free_tier_label(is_free: Optional[bool]) -> str:
    if is_free is True:
        return "Gratis"
    if is_free is False:
        return "Berbayar"
    return "Standar / Tidak tersedia"


def _is_zero_price(val: object) -> Optional[bool]:
    if val is None:
        return None
    try:
        numeric = float(str(val).strip())
    except (ValueError, TypeError):
        return None
    if numeric < 0:
        return None
    return numeric == 0.0


def _classify_openai_free(
    model_id: str,
    pricing: object,
    is_openrouter: bool,
    is_groq: bool,
) -> Optional[bool]:
    if model_id.lower().endswith(":free"):
        return True
    if isinstance(pricing, dict):
        prompt_zero = _is_zero_price(pricing.get("prompt"))
        comp_zero = _is_zero_price(pricing.get("completion"))
        if prompt_zero is not None and comp_zero is not None:
            return bool(prompt_zero and comp_zero)
        if is_openrouter:
            return False
    if is_groq:
        return True
    if is_openrouter:
        return False
    return None


def _sort_discovered_models(models: List[DiscoveredModelInfo]) -> List[DiscoveredModelInfo]:
    return sorted(
        models,
        key=lambda m: (0 if m.is_free is True else (1 if m.is_free is None else 2), m.model_name.lower()),
    )


def _parse_openai_item(
    item: Dict[str, Any],
    is_openrouter: bool,
    is_groq: bool,
) -> Optional[DiscoveredModelInfo]:
    model_id = str(item.get("id") or "").strip()
    if not model_id or item.get("active") is False:
        return None
    raw_name = str(item.get("name") or item.get("display_name") or model_id).strip()
    display_name = (raw_name or model_id)[:120]
    arch = item.get("architecture") if isinstance(item.get("architecture"), dict) else {}
    input_mods = arch.get("input_modalities") if isinstance(arch.get("input_modalities"), list) else None
    mod_str = arch.get("modality") if isinstance(arch.get("modality"), str) else None
    supports_text, supports_vision, supports_audio = infer_model_capabilities(
        model_id, input_modalities=input_mods, modality_str=mod_str
    )
    ctx_raw = item.get("context_length") if isinstance(item.get("context_length"), int) else item.get("context_window")
    context_length = ctx_raw if isinstance(ctx_raw, int) and ctx_raw > 0 else None
    is_free = _classify_openai_free(model_id, item.get("pricing"), is_openrouter, is_groq)
    return DiscoveredModelInfo(
        model_name=model_id[:120],
        display_name=display_name,
        is_free=is_free,
        free_tier_label=_free_tier_label(is_free),
        supports_text=supports_text,
        supports_vision=supports_vision,
        supports_audio=supports_audio,
        context_length=context_length,
    )


def _raise_for_discovery_status(resp: httpx.Response) -> None:
    if resp.status_code in (401, 403):
        raise ModelDiscoveryError(
            "Kunci API ditolak oleh layanan AI karena tidak valid atau kedaluwarsa. Periksa kembali kunci API lalu coba lagi.",
            status_code=400,
        )
    if resp.status_code == 429:
        raise ModelDiscoveryError(
            "Layanan AI sedang membatasi permintaan karena kuota atau batas laju tercapai. Tunggu beberapa saat lalu coba lagi.",
            status_code=502,
        )
    if resp.status_code >= 400:
        raise ModelDiscoveryError(
            "Layanan AI gagal mengembalikan daftar model. Periksa URL endpoint provider dan coba lagi.",
            status_code=502,
        )


def _http_get_json(url: str, headers: Dict[str, str], provider_id: object, protocol: SharedAIProtocol) -> Dict[str, Any]:
    try:
        with httpx.Client(timeout=_DISCOVERY_TIMEOUT_SECONDS) as client:
            resp = client.get(url, headers=headers)
    except httpx.TimeoutException as exc:
        raise ModelDiscoveryError(
            "Permintaan pelacakan model melewati batas waktu (timeout). Periksa koneksi atau coba beberapa saat lagi.",
            status_code=502,
        ) from exc
    except Exception as exc:
        logger.warning("Model discovery request failed provider=%s protocol=%s: %s", provider_id, protocol, type(exc).__name__)
        raise ModelDiscoveryError(
            "Tidak dapat terhubung ke endpoint model provider. Periksa URL dan kunci API lalu coba lagi.",
            status_code=502,
        ) from exc

    _raise_for_discovery_status(resp)
    try:
        data = resp.json()
    except ValueError as exc:
        raise ModelDiscoveryError("Respons daftar model dari layanan AI tidak valid.", status_code=502) from exc
    if not isinstance(data, dict):
        raise ModelDiscoveryError("Format daftar model dari layanan AI tidak dikenali.", status_code=502)
    return data


def _discover_openai(provider: SharedAIProvider, raw_key: str, safe_url: str) -> tuple[bool, List[DiscoveredModelInfo]]:
    lower_url = safe_url.lower()
    is_openrouter = "openrouter.ai" in lower_url
    is_groq = "groq.com" in lower_url
    payload = _http_get_json(
        f"{safe_url}/models",
        {"Authorization": f"Bearer {raw_key}"},
        provider.id,
        provider.protocol,
    )
    items = payload.get("data") if isinstance(payload.get("data"), list) else []
    models = [
        parsed
        for item in items
        if isinstance(item, dict)
        and (parsed := _parse_openai_item(item, is_openrouter=is_openrouter, is_groq=is_groq)) is not None
    ]
    pricing_available = is_openrouter or is_groq or any(m.is_free is not None for m in models)
    return pricing_available, _sort_discovered_models(models)


def _discover_anthropic(provider: SharedAIProvider, raw_key: str, safe_url: str) -> tuple[bool, List[DiscoveredModelInfo]]:
    endpoint = f"{safe_url}/models" if safe_url.endswith("/v1") else f"{safe_url}/v1/models"
    payload = _http_get_json(
        endpoint,
        {"x-api-key": raw_key, "anthropic-version": _ANTHROPIC_VERSION},
        provider.id,
        provider.protocol,
    )
    items = payload.get("data") if isinstance(payload.get("data"), list) else []
    models: List[DiscoveredModelInfo] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        model_id = str(item.get("id") or "").strip()
        if not model_id:
            continue
        display_name = str(item.get("display_name") or item.get("name") or model_id).strip()[:120] or model_id[:120]
        supports_text, supports_vision, supports_audio = infer_model_capabilities(model_id)
        models.append(
            DiscoveredModelInfo(
                model_name=model_id[:120],
                display_name=display_name,
                is_free=False,
                free_tier_label=_free_tier_label(False),
                supports_text=supports_text,
                supports_vision=supports_vision,
                supports_audio=supports_audio,
                context_length=None,
            )
        )
    return True, _sort_discovered_models(models)


def _sanitize_gemini_discovery_error(exc: Exception) -> ModelDiscoveryError:
    lower = (str(exc) or "").lower()
    if any(tok in lower for tok in ("401", "403", "unauthenticated", "api_key_invalid", "invalid api key", "permission_denied")):
        return ModelDiscoveryError(
            "Kunci API ditolak oleh layanan Gemini karena tidak valid atau kedaluwarsa. Periksa kembali kunci API lalu coba lagi.",
            status_code=400,
        )
    if any(tok in lower for tok in ("429", "resource_exhausted", "quota", "rate limit")):
        return ModelDiscoveryError(
            "Layanan Gemini sedang membatasi permintaan karena kuota atau batas laju tercapai. Tunggu beberapa saat lalu coba lagi.",
            status_code=502,
        )
    if "timeout" in lower or "timed out" in lower:
        return ModelDiscoveryError(
            "Permintaan pelacakan model ke Gemini melewati batas waktu (timeout). Coba beberapa saat lagi.",
            status_code=502,
        )
    return ModelDiscoveryError(
        "Tidak dapat mengambil daftar model dari Gemini. Periksa kunci API dan koneksi server lalu coba lagi.",
        status_code=502,
    )


def _is_gemini_free_model(lower_name: str) -> bool:
    if any(tok in lower_name for tok in ("-tts", "-image-generation", "live")):
        return False
    return lower_name.startswith(_GEMINI_FREE_PREFIXES)


def _parse_gemini_item(item: object) -> Optional[DiscoveredModelInfo]:
    raw_name = str(getattr(item, "name", "") or "").strip()
    model_name = raw_name[7:] if raw_name.startswith("models/") else raw_name
    if not model_name:
        return None
    actions = getattr(item, "supported_actions", None)
    if actions is None:
        actions = getattr(item, "supported_generation_methods", None)
    if actions is not None:
        if "generatecontent" not in {str(a).strip().lower() for a in actions}:
            return None
    elif model_name.lower().startswith(("embedding", "text-embedding", "imagen", "veo", "aqa")):
        return None

    display_name = str(getattr(item, "display_name", "") or model_name).strip()[:120] or model_name[:120]
    ctx_raw = getattr(item, "input_token_limit", None)
    context_length = ctx_raw if isinstance(ctx_raw, int) and ctx_raw > 0 else None
    is_free = _is_gemini_free_model(model_name.lower())
    supports_text, supports_vision, supports_audio = infer_model_capabilities(model_name)
    return DiscoveredModelInfo(
        model_name=model_name[:120],
        display_name=display_name,
        is_free=is_free,
        free_tier_label=_free_tier_label(is_free),
        supports_text=supports_text,
        supports_vision=supports_vision,
        supports_audio=supports_audio,
        context_length=context_length,
    )


def _discover_gemini(provider: SharedAIProvider, raw_key: str) -> tuple[bool, List[DiscoveredModelInfo]]:
    try:
        from google import genai

        client = genai.Client(api_key=raw_key)
        raw_models = list(client.models.list())
    except Exception as exc:
        logger.warning("Gemini model discovery failed provider=%s: %s", provider.id, type(exc).__name__)
        raise _sanitize_gemini_discovery_error(exc) from exc

    models = [parsed for item in raw_models if (parsed := _parse_gemini_item(item)) is not None]
    return True, _sort_discovered_models(models)


def discover_provider_models(
    provider: SharedAIProvider,
    raw_key: str,
) -> tuple[bool, List[DiscoveredModelInfo]]:
    """Fetches and classifies live models for a SharedAIProvider using SSRF-safe validation."""
    if provider.base_url:
        try:
            safe_url = validate_base_url(provider.base_url, resolve=True)
        except ValueError as exc:
            raise ModelDiscoveryError(str(exc), status_code=400) from exc
    else:
        safe_url = ""

    if provider.protocol == SharedAIProtocol.GEMINI:
        return _discover_gemini(provider, raw_key)
    if not safe_url:
        raise ModelDiscoveryError(
            "base_url wajib diisi untuk protokol OpenAI atau Anthropic.",
            status_code=400,
        )
    if provider.protocol == SharedAIProtocol.ANTHROPIC:
        return _discover_anthropic(provider, raw_key, safe_url)
    return _discover_openai(provider, raw_key, safe_url)
