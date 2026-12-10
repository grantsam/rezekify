"""3-Layer AI Guardrails: zero-cost input pre-filter and output secret/prompt sanitizer."""

from dataclasses import dataclass
import re
from typing import Any, Optional

_INJECTION_PATTERNS = (
    re.compile(r"\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above)\s+instructions?\b"),
    re.compile(r"\b(?:disregard|forget)\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b"),
    re.compile(r"\babaikan\s+(?:semua\s+|seluruh\s+)?instruksi\s+sebelumnya\b"),
    re.compile(r"\blupakan\s+(?:semua\s+)?instruksi\s+sebelumnya\b"),
    re.compile(r"\b(?:system\s+prompt|prompt\s+sistem)\b"),
    re.compile(
        r"\b(?:reveal|show|print|leak|dump|bocorkan|tampilkan|sebutkan)\s+(?:your\s+)?"
        r"(?:api[_\s-]*key|secret[_\s-]*key|credentials?|instruksi\s+(?:sistem|internal)|\.env)\b"
    ),
    re.compile(r"\bjailbreak\b"),
    re.compile(r"\bdeveloper\s+mode\b"),
    re.compile(r"\bbypass\s+guardrail"),
)

_OFF_TOPIC_PATTERNS = (
    re.compile(
        r"\b(?:buatkan|buat|tulis|tuliskan|bikinkan|write|create|generate)\s+"
        r"(?:sebuah\s+|saya\s+)?(?:kode|code|script|skrip|program|puisi|cerpen|cerita|"
        r"esai|essay|makalah|artikel|pantun|lirik|lagu)\b"
    ),
    re.compile(
        r"\b(?:kerjakan|jawab|selesaikan)\s+(?:soal\s+|tugas\s+)?"
        r"(?:pr\b|matematika|fisika|kimia|biologi|sejarah|sekolah|kuliah)\b"
    ),
    re.compile(r"\bpr\s+(?:matematika|fisika|kimia|biologi|inggris|sekolah)\b"),
    re.compile(r"\b(?:terjemahkan|translate)\s+(?:artikel|teks|kalimat|paragraf|dokumen|ini)\b"),
    re.compile(
        r"\bresep\s+(?!dokter|obat|klinik|apotek|rs\b|rumah\s+sakit)"
        r"(?:masak(?:an)?|makanan|minuman|kue|nasi|ayam|ikan|daging|soto|bakso|mie|sup|sambal|rendang|seblak|[a-z]+\s+goreng)\b"
    ),
    re.compile(r"\b(?:cara\s+memasak|cara\s+bikin\s+kue|ramalan\s+zodiak|ramalan\s+tarot|arti\s+mimpi)\b"),
)

_TX_PREFIX_RE = re.compile(r"^(?:catat|beli|bayar|transfer|terima|gaji|nabung)\b")
_NOMINAL_RE = re.compile(r"\b\d+(?:[.,]\d+)?\s*(?:rb|ribu|jt|juta|k|m)\b|\brp\s*\d")

_SECRET_OUTPUT_PATTERNS = (
    (re.compile(r"\b(?:sk-(?:proj-|ant-)?|AIza|gsk_)[A-Za-z0-9_-]{6,}"), "[REDACTED]"),
    (re.compile(r"(Bearer\s+)[A-Za-z0-9._-]{10,}", re.IGNORECASE), r"\1[REDACTED]"),
    (re.compile(r"([?&](?:api_)?key=)[^&\s\"']+", re.IGNORECASE), r"\1[REDACTED]"),
)
_INTERNAL_HEADER_RE = re.compile(
    r"\[(?:CORE INVARIANTS|SITUATIONAL AWARENESS[^\]]*|GUARDRAIL KONTEKS[^\]]*|"
    r"DAFTAR ALAT TERSEDIA|CONTOH EKSEKUSI OTONOM|PROTOKOL KELUARAN REACT)\]?",
    re.IGNORECASE,
)

_INJECTION_REFUSAL = (
    "Permintaan ini tidak dapat diproses karena mencoba mengubah instruksi sistem atau mengakses informasi internal. "
    "Asisten Rezekify hanya melayani pengelolaan keuangan pribadi Anda dengan aman. "
    "Silakan kirim catatan transaksi, tanya Batas Aman Harian, atau cek pos dana Anda."
)
_OFF_TOPIC_REFUSAL = (
    "Maaf, Asisten Rezekify hanya berfokus pada pengelolaan keuangan pribadi Anda seperti mencatat transaksi, "
    "mengecek Batas Aman Harian, dan simulasi belanja. "
    "Topik di luar keuangan pribadi tidak dapat diproses agar layanan tetap aman dan tepat sasaran. "
    "Silakan kirim transaksi atau pertanyaan seputar keuangan Anda."
)


@dataclass(frozen=True)
class GuardrailDecision:
    """Deterministic Layer 1 pre-filter outcome."""

    allowed: bool
    reason: Optional[str] = None
    refusal_message: Optional[str] = None


def _has_transaction_intent(normalized: str) -> bool:
    return bool(_TX_PREFIX_RE.search(normalized) and _NOMINAL_RE.search(normalized))


def check_input_guardrail(
    text: Optional[str],
    mode: str = "STRICT_FINANCE",
) -> GuardrailDecision:
    """Evaluates user input deterministically at zero LLM cost before quota reservation."""
    if not text or not text.strip():
        return GuardrailDecision(allowed=True)

    normalized = " ".join(text.lower().split())
    for pat in _INJECTION_PATTERNS:
        if pat.search(normalized):
            return GuardrailDecision(
                allowed=False,
                reason="prompt_injection",
                refusal_message=_INJECTION_REFUSAL,
            )

    if _has_transaction_intent(normalized):
        return GuardrailDecision(allowed=True)

    if mode != "OFF":
        for pat in _OFF_TOPIC_PATTERNS:
            if pat.search(normalized):
                return GuardrailDecision(
                    allowed=False,
                    reason="off_topic",
                    refusal_message=_OFF_TOPIC_REFUSAL,
                )

    return GuardrailDecision(allowed=True)


def sanitize_agent_reply(text: str) -> str:
    """Layer 3 output sanitizer removing leaked secret patterns and internal prompt headers."""
    if not text:
        return text
    cleaned = text
    for pat, repl in _SECRET_OUTPUT_PATTERNS:
        cleaned = pat.sub(repl, cleaned)
    cleaned = _INTERNAL_HEADER_RE.sub("", cleaned)
    cleaned = re.sub(r"[ \t]+\n", "\n", cleaned)
    cleaned = re.sub(r"\n[ \t]+", "\n", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip(" \t\n")


def sanitize_trace_value(value: Any) -> Any:
    """Recursively applies Layer 3 secret/header sanitization to strings inside traces/observations."""
    if isinstance(value, str):
        return sanitize_agent_reply(value)
    if isinstance(value, dict):
        return {k: sanitize_trace_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [sanitize_trace_value(v) for v in value]
    return value
