"""Upload security service: bounded streaming, filename sanitization, magic-byte sniffing, and Pillow EXIF stripping."""

import io
import os
from typing import Any, Optional
import warnings

from fastapi import HTTPException, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError

# ponytail: in-process Pillow decode with 10MB/25MP/2048px ceilings; move transcoding to an
# isolated worker queue only if burst upload concurrency or HEIC/video transcoding becomes required.
ALLOWED_RECEIPT_MIMES = frozenset({"image/jpeg", "image/png", "image/webp"})
ALLOWED_VOICE_MIMES = frozenset(
    {
        "audio/webm",
        "audio/ogg",
        "audio/wav",
        "audio/x-wav",
        "audio/wave",
        "audio/mp4",
        "audio/m4a",
        "audio/x-m4a",
        "audio/mpeg",
        "audio/mp3",
        "video/webm",
    }
)
MAX_WEB_RECEIPT_BYTES = 10 * 1024 * 1024
MAX_WEB_VOICE_BYTES = 10 * 1024 * 1024
UPLOAD_CHUNK_BYTES = 64 * 1024
MAX_IMAGE_PIXELS = 25_000_000
MAX_NORMALIZED_DIMENSION = 2048

Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

_MAX_FILENAME_CHARS = 120
_IMAGE_SAVE_FORMATS: dict[str, tuple[str, dict[str, Any]]] = {
    "image/jpeg": ("JPEG", {"quality": 90}),
    "image/png": ("PNG", {}),
    "image/webp": ("WEBP", {"quality": 90}),
}
_AUDIO_CONTAINER_MIMES: dict[str, frozenset[str]] = {
    "audio/webm": frozenset({"audio/webm", "video/webm"}),
    "audio/ogg": frozenset({"audio/ogg"}),
    "audio/wav": frozenset({"audio/wav", "audio/x-wav", "audio/wave"}),
    "audio/mp4": frozenset({"audio/mp4", "audio/m4a", "audio/x-m4a"}),
    "audio/mpeg": frozenset({"audio/mpeg", "audio/mp3"}),
}


_AUDIO_EXTENSION_MAP: dict[str, str] = {
    "audio/webm": ".webm",
    "video/webm": ".webm",
    "audio/ogg": ".ogg",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/mp4": ".m4a",
    "audio/m4a": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
}


def _normalize_mime(declared_mime: Optional[str]) -> Optional[str]:
    """Extracts lowercased media type without MIME parameters."""
    if not declared_mime:
        return None
    normalized = declared_mime.split(";", 1)[0].strip().lower()
    return normalized or None


def audio_extension_for_mime(mime_type: Optional[str], default: str = ".ogg") -> str:
    """Returns canonical file extension for a supported audio/video MIME type."""
    norm_mime = _normalize_mime(mime_type)
    return _AUDIO_EXTENSION_MAP.get(norm_mime or "", default)


def sanitize_filename(raw_name: Optional[str], default: str = "upload") -> str:
    """Strips path traversal, control characters, dotfile prefixes, and bounds length to 120 chars."""
    base = (raw_name or "").replace("\\", "/").rsplit("/", 1)[-1]
    no_ctrl = "".join(ch for ch in base if ord(ch) >= 32 and ord(ch) != 127)
    collapsed = " ".join(no_ctrl.split())
    cleaned = collapsed.lstrip(". ").strip()
    if not cleaned:
        return default
    if len(cleaned) > _MAX_FILENAME_CHARS:
        stem, ext = os.path.splitext(cleaned)
        if ext and len(ext) <= 16 and stem:
            cleaned = f"{stem[: _MAX_FILENAME_CHARS - len(ext)].rstrip()}{ext}"
        else:
            cleaned = cleaned[:_MAX_FILENAME_CHARS].rstrip()
    return cleaned or default


async def read_upload_bounded(
    file: UploadFile,
    max_bytes: int,
    *,
    empty_detail: str,
    oversized_detail: str,
) -> bytes:
    """Streams an UploadFile in fixed chunks and aborts immediately if max_bytes is exceeded."""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(UPLOAD_CHUNK_BYTES)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(status_code=400, detail=oversized_detail)
        chunks.append(chunk)
    if total == 0:
        raise HTTPException(status_code=400, detail=empty_detail)
    return b"".join(chunks)


def sniff_image_mime(raw_bytes: bytes) -> Optional[str]:
    """Identifies supported image MIME type solely from magic byte headers."""
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(raw_bytes) >= 12 and raw_bytes.startswith(b"RIFF") and raw_bytes[8:12] == b"WEBP":
        return "image/webp"
    return None


def _normalize_image_mode(img: Image.Image, target_mime: str) -> Image.Image:
    """Converts decoded image into a clean RGB or RGBA mode compatible with target_mime."""
    if img.mode == "P":
        img = img.convert("RGBA" if "transparency" in img.info else "RGB")
    if target_mime == "image/jpeg":
        if img.mode in ("RGBA", "LA"):
            background = Image.new("RGB", img.size, (255, 255, 255))
            background.paste(img, mask=img.split()[-1])
            return background
        return img if img.mode == "RGB" else img.convert("RGB")
    if img.mode in ("RGB", "RGBA"):
        return img
    return img.convert("RGBA" if img.mode in ("LA", "PA") else "RGB")


def validate_and_sanitize_image(
    raw_bytes: bytes,
    declared_mime: Optional[str] = None,
    *,
    require_declared_mime: bool = True,
) -> tuple[bytes, str]:
    """Validates image headers/pixels, strips EXIF/metadata via Pillow re-encoding, and normalizes size."""
    if not raw_bytes:
        raise ValueError("File gambar kosong.")

    norm_declared = _normalize_mime(declared_mime)
    if (require_declared_mime or norm_declared is not None) and norm_declared not in ALLOWED_RECEIPT_MIMES:
        raise ValueError("Format file tidak didukung. Harap unggah file gambar (JPEG, PNG, WebP).")

    sniffed = sniff_image_mime(raw_bytes)
    if not sniffed or (norm_declared is not None and norm_declared != sniffed):
        raise ValueError("Format file tidak didukung atau header file tidak valid.")

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            expected_format = _IMAGE_SAVE_FORMATS[sniffed][0]
            with Image.open(io.BytesIO(raw_bytes), formats=[expected_format]) as opened:
                if opened.width <= 0 or opened.height <= 0 or (opened.width * opened.height) > MAX_IMAGE_PIXELS:
                    raise ValueError("Format file tidak didukung atau header file tidak valid.")
                opened.load()
                img = ImageOps.exif_transpose(opened)
                img.load()
                if max(img.size) > MAX_NORMALIZED_DIMENSION:
                    img.thumbnail(
                        (MAX_NORMALIZED_DIMENSION, MAX_NORMALIZED_DIMENSION),
                        Image.Resampling.LANCZOS,
                    )
                img = _normalize_image_mode(img, sniffed)
                img.info.clear()
                fmt, save_kwargs = _IMAGE_SAVE_FORMATS[sniffed]
                out = io.BytesIO()
                img.save(out, format=fmt, **save_kwargs)
                return out.getvalue(), sniffed
    except (
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
        UnidentifiedImageError,
        SyntaxError,
        EOFError,
        OSError,
        ValueError,
    ) as exc:
        raise ValueError("Format file tidak didukung atau header file tidak valid.") from exc


def _is_valid_mp3_frame_sync(raw_bytes: bytes) -> bool:
    """Validates 4-byte MPEG audio frame sync while rejecting UTF-16 BOMs and reserved fields."""
    return (
        len(raw_bytes) >= 4
        and not raw_bytes.startswith(b"\xff\xfe")
        and raw_bytes[0] == 0xFF
        and (raw_bytes[1] & 0xE0) == 0xE0
        and (raw_bytes[1] & 0x18) != 0x08
        and (raw_bytes[1] & 0x06) != 0x00
        and (raw_bytes[2] & 0xF0) != 0xF0
        and (raw_bytes[2] & 0x0C) != 0x0C
    )


def sniff_audio_mime(raw_bytes: bytes) -> Optional[str]:
    """Identifies supported audio container MIME type from binary magic bytes."""
    if raw_bytes.startswith(b"\x1a\x45\xdf\xa3"):
        return "audio/webm"
    if raw_bytes.startswith(b"OggS"):
        return "audio/ogg"
    if len(raw_bytes) >= 12 and raw_bytes.startswith(b"RIFF") and raw_bytes[8:12] == b"WAVE":
        return "audio/wav"
    if len(raw_bytes) >= 8 and raw_bytes[4:8] == b"ftyp":
        return "audio/mp4"
    if raw_bytes.startswith(b"ID3") or _is_valid_mp3_frame_sync(raw_bytes):
        return "audio/mpeg"
    return None


def validate_audio_payload(
    raw_bytes: bytes,
    declared_mime: Optional[str] = None,
    *,
    require_declared_mime: bool = False,
) -> str:
    """Validates non-empty audio bytes, optional/required declared MIME, and container magic-byte match."""
    if not raw_bytes:
        raise ValueError("File audio kosong.")

    norm_declared = _normalize_mime(declared_mime)
    if (require_declared_mime or norm_declared is not None) and norm_declared not in ALLOWED_VOICE_MIMES:
        raise ValueError("Format file audio tidak didukung. Harap gunakan WebM, OGG, WAV, MP4, atau MP3.")

    sniffed = sniff_audio_mime(raw_bytes)
    allowed_for_container = _AUDIO_CONTAINER_MIMES.get(sniffed or "", frozenset())
    if not sniffed or (norm_declared is not None and norm_declared not in allowed_for_container):
        raise ValueError("Format file audio tidak valid atau berkas rusak. Harap gunakan WebM, OGG, WAV, MP4, atau MP3.")

    return norm_declared or sniffed
