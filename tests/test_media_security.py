"""Tests for upload media security, Pillow EXIF stripping, decompression bomb defense, audio sniffing, and Telegram guards."""

import io
import json
import struct
from unittest.mock import AsyncMock, MagicMock, patch
import zlib
import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin

from rezekify.agent.key_pool import RotaryKeyPool
from rezekify.agent.providers.base import BYOKConfig
from rezekify.agent.providers.openai_compatible import OpenAICompatibleAdapter
from rezekify.agent.runtime import ReActAgent
from rezekify.api.deps import get_db
from rezekify.api.main import app
from rezekify.core.security import create_access_token
from rezekify.gateway.telegram_bot import TelegramGateway
from rezekify.services.media_security import (
    MAX_IMAGE_PIXELS,
    MAX_NORMALIZED_DIMENSION,
    MAX_WEB_RECEIPT_BYTES,
    MAX_WEB_VOICE_BYTES,
    UPLOAD_CHUNK_BYTES,
    read_upload_bounded,
    sanitize_filename,
    sniff_audio_mime,
    sniff_image_mime,
    validate_and_sanitize_image,
    validate_audio_payload,
)


@pytest.fixture(autouse=True)
def override_db(db_session):
    def _get_db():
        yield db_session

    old_override = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = _get_db
    try:
        yield
    finally:
        if old_override is not None:
            app.dependency_overrides[get_db] = old_override
        else:
            app.dependency_overrides.pop(get_db, None)


def _make_image_with_metadata(
    fmt: str,
    size: tuple[int, int] = (32, 24),
    *,
    orientation: int | None = None,
) -> bytes:
    """Builds a real encoded JPEG/PNG/WebP image carrying EXIF/GPS/ICC/text metadata."""
    mode = "RGB" if fmt == "JPEG" else "RGBA"
    img = Image.new(mode, size, (40, 120, 200) if mode == "RGB" else (40, 120, 200, 255))
    exif = Image.Exif()
    exif[0x010F] = "SecretPhoneMaker"
    exif[0x8825] = {1: "S", 2: (6.0, 12.0, 0.0)}
    if orientation is not None:
        exif[0x0112] = orientation

    buf = io.BytesIO()
    if fmt == "PNG":
        pnginfo = PngImagePlugin.PngInfo()
        pnginfo.add_text("Author", "SecretGPSOwner")
        img.save(buf, format="PNG", exif=exif, pnginfo=pnginfo)
    elif fmt == "WEBP":
        img.save(buf, format="WEBP", exif=exif, icc_profile=b"fake-icc-profile")
    else:
        img.save(buf, format="JPEG", exif=exif, icc_profile=b"fake-icc-profile", quality=92)
    return buf.getvalue()


def test_sanitize_filename_removes_traversal_control_chars_and_bounds_length():
    assert sanitize_filename("../../etc/passwd") == "passwd"
    assert sanitize_filename("..\\..\\secret\\struk.jpg") == "struk.jpg"
    assert sanitize_filename("receipt\r\n\x00\x7f  ku.jpg") == "receipt ku.jpg"
    assert sanitize_filename("   ..   ", default="struk") == "struk"
    assert sanitize_filename("../../", default="struk") == "struk"
    assert sanitize_filename(None, default="struk") == "struk"
    assert sanitize_filename(".env", default="struk") == "env"

    long_name = "a" * 200 + ".jpg"
    sanitized_long = sanitize_filename(long_name)
    assert len(sanitized_long) <= 120
    assert sanitized_long.endswith(".jpg")

    no_ext_long = "b" * 200
    assert len(sanitize_filename(no_ext_long)) == 120


def test_sniff_image_and_audio_magic_bytes():
    assert sniff_image_mime(_make_image_with_metadata("JPEG")) == "image/jpeg"
    assert sniff_image_mime(_make_image_with_metadata("PNG")) == "image/png"
    assert sniff_image_mime(_make_image_with_metadata("WEBP")) == "image/webp"
    assert sniff_image_mime(b"%PDF-1.5") is None

    assert sniff_audio_mime(b"\x1a\x45\xdf\xa3webm-payload") == "audio/webm"
    assert sniff_audio_mime(b"OggS\x00\x02opus-payload") == "audio/ogg"
    assert sniff_audio_mime(b"RIFF\x24\x00\x00\x00WAVEfmt ") == "audio/wav"
    assert sniff_audio_mime(b"\x00\x00\x00\x20ftypM4A ") == "audio/mp4"
    assert sniff_audio_mime(b"ID3\x04\x00\x00") == "audio/mpeg"
    assert sniff_audio_mime(b"\xff\xfb\x90\x00mp3") == "audio/mpeg"
    assert sniff_audio_mime(b"%PDF-1.5") is None
    assert sniff_audio_mime(b"MZ\x90\x00") is None


@pytest.mark.asyncio
async def test_read_upload_bounded_aborts_early_without_buffering_rest():
    class SpyUploadFile:
        def __init__(self, chunks: list[bytes]):
            self._chunks = chunks
            self.calls = 0

        async def read(self, size: int = -1) -> bytes:
            self.calls += 1
            if self.calls > 3:
                raise AssertionError("Stream should have aborted before reading tail chunks")
            if not self._chunks:
                return b""
            return self._chunks.pop(0)

    # 3 chunks of UPLOAD_CHUNK_BYTES exceed limit of 2 * UPLOAD_CHUNK_BYTES
    limit = 2 * UPLOAD_CHUNK_BYTES
    spy = SpyUploadFile([b"a" * UPLOAD_CHUNK_BYTES, b"b" * UPLOAD_CHUNK_BYTES, b"c", b"d" * 1024])
    with pytest.raises(HTTPException) as exc_info:
        await read_upload_bounded(
            spy,  # type: ignore[arg-type]
            limit,
            empty_detail="Empty",
            oversized_detail="Too large",
        )
    assert exc_info.value.status_code == 400
    assert exc_info.value.detail == "Too large"
    assert spy.calls == 3

    empty_spy = SpyUploadFile([b""])
    with pytest.raises(HTTPException) as empty_exc:
        await read_upload_bounded(
            empty_spy,  # type: ignore[arg-type]
            limit,
            empty_detail="Empty",
            oversized_detail="Too large",
        )
    assert empty_exc.value.status_code == 400
    assert empty_exc.value.detail == "Empty"


@pytest.mark.parametrize(
    ("fmt", "mime"),
    [("JPEG", "image/jpeg"), ("PNG", "image/png"), ("WEBP", "image/webp")],
)
def test_receipt_upload_strips_exif_and_sanitizes_filename_end_to_end(
    sample_user, db_session, fmt, mime
):
    raw_bytes = _make_image_with_metadata(fmt)
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}

    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_message_async",
        new_callable=AsyncMock,
        return_value={"reply": "Struk bersih diproses", "transaction_id": None, "transaction": None, "telemetry": None},
    ) as mock_handle:
        ext = "jpg" if fmt == "JPEG" else fmt.lower()
        res = client.post(
            "/api/v1/dashboard/ai-receipt",
            files={"file": (f"../../evil   struk.{ext}", io.BytesIO(raw_bytes), mime)},
            headers=headers,
        )

    assert res.status_code == 200
    forwarded_bytes = mock_handle.call_args.kwargs["image_bytes"]
    assert mock_handle.call_args.kwargs["mime_type"] == mime
    with Image.open(io.BytesIO(forwarded_bytes)) as clean_img:
        assert dict(clean_img.getexif()) == {}
        assert "exif" not in clean_img.info
        assert "icc_profile" not in clean_img.info
        assert "Author" not in clean_img.info

    history = client.get("/api/v1/dashboard/ai-chat/messages", headers=headers).json()
    receipt_msg = next(m for m in history if m["role"] == "user")
    assert receipt_msg["metadata"]["filename"] == f"evil struk.{ext}"
    assert ".." not in receipt_msg["metadata"]["filename"]
    assert "\r" not in receipt_msg["metadata"]["filename"]


def test_image_sanitization_transposes_exif_orientation_and_downscales():
    oriented_bytes = _make_image_with_metadata("JPEG", size=(60, 30), orientation=6)
    clean_bytes, mime = validate_and_sanitize_image(oriented_bytes, "image/jpeg")
    assert mime == "image/jpeg"
    with Image.open(io.BytesIO(clean_bytes)) as clean_img:
        assert clean_img.size == (30, 60)
        assert dict(clean_img.getexif()) == {}

    oversized_dim_buf = io.BytesIO()
    Image.new("RGB", (3000, 1500), (10, 20, 30)).save(oversized_dim_buf, format="PNG")
    downscaled_bytes, png_mime = validate_and_sanitize_image(oversized_dim_buf.getvalue(), "image/png")
    assert png_mime == "image/png"
    with Image.open(io.BytesIO(downscaled_bytes)) as downscaled_img:
        assert max(downscaled_img.size) <= MAX_NORMALIZED_DIMENSION
        assert downscaled_img.size == (2048, 1024)


def test_receipt_upload_rejects_decompression_bomb_with_400(sample_user):
    # Create a tiny valid PNG on disk/memory whose IHDR exceeds MAX_IMAGE_PIXELS (5001 x 5001 = 25,010,001)
    # Pillow allows creating it only if MAX_IMAGE_PIXELS is momentarily bypassed during test fixture generation
    old_limit = Image.MAX_IMAGE_PIXELS
    try:
        Image.MAX_IMAGE_PIXELS = None
        bomb_buf = io.BytesIO()
        Image.new("RGB", (5001, 5001), (255, 255, 255)).save(bomb_buf, format="PNG")
        bomb_bytes = bomb_buf.getvalue()
    finally:
        Image.MAX_IMAGE_PIXELS = old_limit

    with pytest.raises(ValueError, match="Format file tidak didukung atau header file tidak valid."):
        validate_and_sanitize_image(bomb_bytes, "image/png")

    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    res = client.post(
        "/api/v1/dashboard/ai-receipt",
        files={"file": ("bomb.png", io.BytesIO(bomb_bytes), "image/png")},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert res.status_code == 400
    assert res.json()["detail"] == "Format file tidak didukung atau header file tidak valid."


def test_receipt_upload_rejects_truncated_corrupt_image_and_mime_mismatch(sample_user):
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}

    truncated_jpeg = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x01\x00`\x00`\x00\x00\xff\xdb"
    res_trunc = client.post(
        "/api/v1/dashboard/ai-receipt",
        files={"file": ("trunc.jpg", io.BytesIO(truncated_jpeg), "image/jpeg")},
        headers=headers,
    )
    assert res_trunc.status_code == 400
    assert res_trunc.json()["detail"] == "Format file tidak didukung atau header file tidak valid."

    valid_png = _make_image_with_metadata("PNG")
    res_mismatch = client.post(
        "/api/v1/dashboard/ai-receipt",
        files={"file": ("spoof.jpg", io.BytesIO(valid_png), "image/jpeg")},
        headers=headers,
    )
    assert res_mismatch.status_code == 400
    assert res_mismatch.json()["detail"] == "Format file tidak didukung atau header file tidak valid."


def test_voice_upload_rejects_spoofed_audio_and_accepts_codec_params(sample_user):
    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    headers = {"Authorization": f"Bearer {token}"}

    # 1. PDF bytes disguised as audio/webm
    res_pdf = client.post(
        "/api/v1/dashboard/ai-voice",
        files={"file": ("spoof.webm", io.BytesIO(b"%PDF-1.4\n1 0 obj"), "audio/webm")},
        headers=headers,
    )
    assert res_pdf.status_code == 400
    assert "Format file audio tidak valid atau berkas rusak" in res_pdf.json()["detail"]

    # 2. EXE/plain text disguised as audio/webm
    res_exe = client.post(
        "/api/v1/dashboard/ai-voice",
        files={"file": ("evil.webm", io.BytesIO(b"MZ\x90\x00not-audio"), "audio/webm")},
        headers=headers,
    )
    assert res_exe.status_code == 400

    # 3. Missing/empty Content-Type rejected
    with pytest.raises(ValueError, match="Format file audio tidak didukung"):
        validate_audio_payload(b"\x1a\x45\xdf\xa3valid-webm", "", require_declared_mime=True)

    res_empty_mime = client.post(
        "/api/v1/dashboard/ai-voice",
        files={"file": ("voice.webm", io.BytesIO(b"\x1a\x45\xdf\xa3valid-webm"), "")},
        headers=headers,
    )
    assert res_empty_mime.status_code == 400
    assert res_empty_mime.json()["detail"] == "Format file audio tidak didukung. Harap gunakan WebM, OGG, WAV, MP4, atau MP3."

    # 4. WAV bytes falsely labeled audio/webm rejected
    res_wav_as_webm = client.post(
        "/api/v1/dashboard/ai-voice",
        files={"file": ("wrong.webm", io.BytesIO(b"RIFF\x24\x00\x00\x00WAVEfmt "), "audio/webm")},
        headers=headers,
    )
    assert res_wav_as_webm.status_code == 400
    assert "Format file audio tidak valid atau berkas rusak" in res_wav_as_webm.json()["detail"]

    # 5. Browser codec parameter "audio/webm;codecs=opus" accepted and normalized
    with patch(
        "rezekify.agent.orchestrator.AgentOrchestrator.handle_voice_async",
        new_callable=AsyncMock,
        return_value={"reply": "Tercatat!", "transcription": "beli kopi", "success": True},
    ) as mock_voice:
        res_ok = client.post(
            "/api/v1/dashboard/ai-voice",
            files={"file": ("voice.webm", io.BytesIO(b"\x1a\x45\xdf\xa3opus-audio"), "audio/webm;codecs=opus")},
            headers=headers,
        )
    assert res_ok.status_code == 200
    assert mock_voice.call_args.kwargs["mime_type"] == "audio/webm"


def test_telegram_photo_and_voice_reject_corrupt_spoofed_and_strip_exif(db_session, sample_user):
    sample_user.telegram_chat_id = 314159
    db_session.commit()

    gateway = TelegramGateway(db_session)
    gateway.orchestrator.handle_message = MagicMock(return_value="OK")
    gateway.orchestrator.handle_voice = MagicMock(return_value={"success": True, "transcription": "tes", "reply": "OK"})

    # 1. Corrupt/non-image photo rejected without calling orchestrator
    bad_photo_reply = gateway.process_photo_message(chat_id=314159, image_bytes=b"%PDF-1.4-not-an-image")
    assert "Format file tidak didukung" in bad_photo_reply
    gateway.orchestrator.handle_message.assert_not_called()

    # 2. Oversized photo rejected without calling orchestrator
    huge_photo_reply = gateway.process_photo_message(chat_id=314159, image_bytes=b"x" * (MAX_WEB_RECEIPT_BYTES + 1))
    assert "10MB" in huge_photo_reply
    gateway.orchestrator.handle_message.assert_not_called()

    # 3. Valid photo with EXIF strips metadata before calling orchestrator
    dirty_jpeg = _make_image_with_metadata("JPEG")
    ok_photo_reply = gateway.process_photo_message(chat_id=314159, image_bytes=dirty_jpeg, caption="struk")
    assert ok_photo_reply == "OK"
    sent_bytes = gateway.orchestrator.handle_message.call_args.kwargs["image_bytes"]
    with Image.open(io.BytesIO(sent_bytes)) as clean_img:
        assert dict(clean_img.getexif()) == {}

    # 4. Spoofed voice bytes rejected without calling orchestrator
    bad_voice_reply = gateway.process_voice_message(chat_id=314159, audio_bytes=b"plain-text-not-audio")
    assert "Format file audio tidak valid" in bad_voice_reply
    gateway.orchestrator.handle_voice.assert_not_called()

    # 5. Oversized voice rejected without calling orchestrator
    huge_voice_reply = gateway.process_voice_message(chat_id=314159, audio_bytes=b"x" * (MAX_WEB_VOICE_BYTES + 1))
    assert "10MB" in huge_voice_reply
    gateway.orchestrator.handle_voice.assert_not_called()


def test_malformed_apng_syntax_error_and_eof_error_rejected_cleanly(sample_user):
    png_buf = io.BytesIO()
    Image.new("RGB", (2, 2), (255, 0, 0)).save(png_buf, format="PNG")
    raw = png_buf.getvalue()
    idat_idx = raw.find(b"IDAT") - 4
    actl = struct.pack(">II", 2, 0)
    actl_chunk = struct.pack(">I", 8) + b"acTL" + actl + struct.pack(">I", zlib.crc32(b"acTL" + actl) & 0xFFFFFFFF)
    iend_idx = raw.find(b"IEND") - 4
    fdat = struct.pack(">I", 1) + b"notzlib"
    fdat_chunk = struct.pack(">I", len(fdat)) + b"fdAT" + fdat + struct.pack(">I", zlib.crc32(b"fdAT" + fdat) & 0xFFFFFFFF)
    bad_apng = raw[:idat_idx] + actl_chunk + raw[idat_idx:iend_idx] + fdat_chunk + raw[iend_idx:]

    with pytest.raises(ValueError, match="Format file tidak didukung atau header file tidak valid."):
        validate_and_sanitize_image(bad_apng, "image/png")

    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    res = client.post(
        "/api/v1/dashboard/ai-receipt",
        files={"file": ("bad_apng.png", io.BytesIO(bad_apng), "image/png")},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert res.status_code == 400
    assert res.json()["detail"] == "Format file tidak didukung atau header file tidak valid."

    # Verify EOFError inside Image.open/load also converts cleanly to ValueError
    with patch("rezekify.services.media_security.ImageOps.exif_transpose", side_effect=EOFError("unexpected EOF")):
        with pytest.raises(ValueError, match="Format file tidak didukung atau header file tidak valid."):
            validate_and_sanitize_image(raw, "image/png")


def test_double_max_pixels_decompression_bomb_error_rejected_with_400(sample_user):
    png_buf = io.BytesIO()
    Image.new("RGB", (2, 2), (255, 255, 255)).save(png_buf, format="PNG")
    raw = bytearray(png_buf.getvalue())
    # 8000 x 8000 = 64,000,000 pixels > 2 * MAX_IMAGE_PIXELS (50,000,000) -> triggers DecompressionBombError
    ihdr = struct.pack(">IIBBBBB", 8000, 8000, 8, 2, 0, 0, 0)
    raw[16:29] = ihdr
    raw[29:33] = struct.pack(">I", zlib.crc32(b"IHDR" + ihdr) & 0xFFFFFFFF)
    bomb_bytes = bytes(raw)

    with pytest.raises(ValueError, match="Format file tidak didukung atau header file tidak valid."):
        validate_and_sanitize_image(bomb_bytes, "image/png")

    client = TestClient(app)
    token = create_access_token({"sub": str(sample_user.id)})
    res = client.post(
        "/api/v1/dashboard/ai-receipt",
        files={"file": ("bomb_8k.png", io.BytesIO(bomb_bytes), "image/png")},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert res.status_code == 400
    assert res.json()["detail"] == "Format file tidak didukung atau header file tidak valid."


@pytest.mark.parametrize(
    "false_positive",
    [b"\xff\xfehello", b"\xff\xe0\x00\x00", b"\xff\xff\xff\xff"],
)
def test_mp3_sync_rejects_utf16_bom_and_invalid_mpeg_headers(false_positive):
    assert sniff_audio_mime(false_positive) is None
    with pytest.raises(ValueError, match="Format file audio tidak valid"):
        validate_audio_payload(false_positive, "audio/mpeg", require_declared_mime=True)

    # Valid MPEG-1 Layer III frame sync (0xFF 0xFB 0x90 0x00) still accepted
    assert sniff_audio_mime(b"\xff\xfb\x90\x00frame-data") == "audio/mpeg"


def test_telegram_forwards_detected_mime_types_for_png_webp_and_voice(db_session, sample_user):
    sample_user.telegram_chat_id = 424242
    db_session.commit()

    gateway = TelegramGateway(db_session)
    gateway.orchestrator.handle_message = MagicMock(return_value="OK")
    gateway.orchestrator.handle_voice = MagicMock(
        return_value={"success": True, "transcription": "tes suara", "reply": "OK"}
    )

    for fmt, expected_mime in [("PNG", "image/png"), ("WEBP", "image/webp")]:
        gateway.orchestrator.handle_message.reset_mock()
        reply = gateway.process_photo_message(
            chat_id=424242, image_bytes=_make_image_with_metadata(fmt), caption="struk"
        )
        assert reply == "OK"
        assert gateway.orchestrator.handle_message.call_args.kwargs["mime_type"] == expected_mime

    from rezekify.core.rate_limit import RateLimiter
    RateLimiter.reset_all()

    for audio_payload, expected_mime in [
        (b"RIFF\x24\x00\x00\x00WAVEfmt ", "audio/wav"),
        (b"\x1a\x45\xdf\xa3webm-voice", "audio/webm"),
    ]:
        gateway.orchestrator.handle_voice.reset_mock()
        reply = gateway.process_voice_message(chat_id=424242, audio_bytes=audio_payload)
        assert "tes suara" in reply
        assert gateway.orchestrator.handle_voice.call_args.kwargs["mime_type"] == expected_mime


@pytest.mark.asyncio
async def test_whisper_extension_and_mime_mapping_across_runtime_and_openai_adapter():
    # 1. OpenAICompatibleAdapter.process_audio maps audio/mp4, audio/x-wav, video/webm accurately
    adapter = OpenAICompatibleAdapter(
        BYOKConfig(protocol="OPENAI", base_url="https://api.openai.com/v1", model="gpt-4o-mini", api_key="sk-test")
    )
    for mime, expected_name in [
        ("audio/mp4", "voice.m4a"),
        ("audio/x-wav", "voice.wav"),
        ("video/webm", "voice.webm"),
    ]:
        captured_files = {}

        def _fake_post(self, url, **kwargs):
            if "audio/transcriptions" in url:
                captured_files["file"] = kwargs["files"]["file"]
                return httpx.Response(200, json={"text": "kopi 10rb"}, request=httpx.Request("POST", url))
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"action":"expense","amount":10000}'}}]},
                request=httpx.Request("POST", url),
            )

        with patch("httpx.Client.post", new=_fake_post):
            res = adapter.process_audio(b"audio-data", mime_type=mime)
        assert res["action"] == "expense"
        assert captured_files["file"][0] == expected_name
        assert captured_files["file"][2] == mime

    # 2. ReActAgent.transcribe_audio + process_audio fallback preserve accurate filename/mime_type
    groq_pool = RotaryKeyPool(keys=["GROQ_KEY_1"])
    gemini_pool = RotaryKeyPool(keys=["GEMINI_KEY_1"])
    agent = ReActAgent(gemini_pool=gemini_pool, groq_pool=groq_pool)

    mock_groq = MagicMock()
    mock_transcription = MagicMock()
    mock_transcription.text = "beli makan 20rb"
    mock_groq.audio.transcriptions.create.return_value = mock_transcription
    mock_chat = MagicMock()
    mock_choice = MagicMock()
    mock_choice.message.content = '{"action":"expense","amount":20000}'
    mock_chat.choices = [mock_choice]
    mock_groq.chat.completions.create.return_value = mock_chat

    mock_gemini = MagicMock()
    mock_gemini.models.generate_content.side_effect = Exception("429 Resource exhausted")

    with patch("google.genai.types.Part.from_bytes"):
        with patch.object(gemini_pool, "get_gemini_client", return_value=mock_gemini):
            with patch.object(groq_pool, "get_groq_client", return_value=mock_groq):
                agent.process_audio(b"mp4-bytes", mime_type="audio/mp4")
                assert mock_groq.audio.transcriptions.create.call_args.kwargs["file"] == (
                    "voice.m4a",
                    b"mp4-bytes",
                    "audio/mp4",
                )

    # 3. ReActAgent.aprocess_audio REST fallback sends accurate extension & mime_type
    for mime, expected_name in [
        ("audio/mp4", "voice.m4a"),
        ("audio/x-wav", "voice.wav"),
        ("video/webm", "voice.webm"),
    ]:
        captured_async_files = {}

        async def _fake_async_post(self, url, **kwargs):
            if "audio/transcriptions" in url:
                captured_async_files["file"] = kwargs["files"]["file"]
                return httpx.Response(200, json={"text": "teh 5rb"}, request=httpx.Request("POST", url))
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"action":"expense","amount":5000}'}}]},
                request=httpx.Request("POST", url),
            )

        with patch.object(
            agent, "_call_gemini_audio_rest_async", side_effect=Exception("429 rate limit")
        ):
            with patch("httpx.AsyncClient.post", new=_fake_async_post):
                out = await agent.aprocess_audio(b"audio-bytes", mime_type=mime)
        assert out["action"] == "expense"
        assert captured_async_files["file"][0] == expected_name
        assert captured_async_files["file"][2] == mime
