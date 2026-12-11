const ABORT_ERROR_MESSAGE =
  'Permintaan terlalu lama diproses. Periksa koneksi Anda lalu coba lagi.';
const NETWORK_ERROR_MESSAGE =
  'Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.';
const DEFAULT_ERROR_MESSAGE =
  'Permintaan gagal diproses karena kendala sementara. Silakan coba beberapa saat lagi.';

const RAW_SYSTEM_DETAILS = new Set([
  'not authenticated',
  'unauthorized',
  'forbidden',
  'not found',
  'method not allowed',
  'payload too large',
  'request entity too large',
  'too many requests',
  'internal server error',
  'bad gateway',
  'service unavailable',
  'gateway timeout',
  'gateway not configured',
  'upstream gateway unavailable',
  'invalid gateway path',
  'failed to read request body',
]);

const RAW_AUTH_DETAIL_MAP: Record<string, string> = {
  'token expired': 'Sesi Anda telah berakhir. Silakan masuk kembali.',
  'jwt expired': 'Sesi Anda telah berakhir. Silakan masuk kembali.',
  'invalid token': 'Sesi Anda telah berakhir. Silakan masuk kembali.',
  'email already exists': 'Email ini sudah terdaftar. Silakan masuk atau gunakan Lupa Kata Sandi.',
  'email already registered': 'Email ini sudah terdaftar. Silakan masuk atau gunakan Lupa Kata Sandi.',
  'saldo sudah sesuai, tidak ada penyesuaian.': 'Saldo sudah sesuai, tidak ada penyesuaian.',
  'rekening nonaktif tidak dapat disesuaikan saldonya.':
    'Rekening nonaktif tidak dapat disesuaikan saldonya.',
  'rekening tidak ditemukan.': 'Rekening tidak ditemukan. Muat ulang halaman lalu coba lagi.',
};

const RAW_REQUEST_STATUS_RE = /^Request failed with status (\d+)$/i;
const NETWORK_ERROR_RE =
  /failed to fetch|networkerror|load failed|network request failed|fetch failed|net::err_/i;

function getStatusFallback(status: number): string {
  switch (status) {
    case 400:
      return 'Permintaan tidak valid karena format data belum sesuai. Periksa kembali data yang Anda kirim.';
    case 401:
      return 'Sesi Anda telah berakhir. Silakan masuk kembali.';
    case 403:
      return 'Akses ditolak. Muat ulang halaman lalu coba lagi.';
    case 404:
      return 'Data yang diminta tidak ditemukan karena mungkin sudah dihapus atau tautan tidak valid. Muat ulang halaman lalu coba lagi.';
    case 413:
      return 'Ukuran file melebihi batas maksimal 4,5 MB. Gunakan file yang lebih kecil.';
    case 422:
      return 'Data yang dikirim tidak valid. Periksa kembali isian Anda.';
    case 429:
      return 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.';
    case 500:
    case 502:
    case 503:
    case 504:
      return 'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.';
    default:
      return DEFAULT_ERROR_MESSAGE;
  }
}

function isRawSystemDetail(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return true;
  if (RAW_SYSTEM_DETAILS.has(normalized)) return true;
  return RAW_REQUEST_STATUS_RE.test(normalized);
}

function translateValidationItem(item: unknown): string | null {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    return trimmed || null;
  }
  if (!item || typeof item !== 'object') {
    return null;
  }

  const record = item as { msg?: unknown; message?: unknown; loc?: unknown; type?: unknown };
  const rawMsg =
    typeof record.msg === 'string'
      ? record.msg
      : typeof record.message === 'string'
        ? record.message
        : '';
  const cleanedMsg = rawMsg.replace(/^Value error,\s*/i, '').trim();
  const locList = Array.isArray(record.loc) ? record.loc.map((part) => String(part).toLowerCase()) : [];
  const type = typeof record.type === 'string' ? record.type.toLowerCase() : '';

  if (
    /not a valid email address/i.test(cleanedMsg) ||
    (type === 'value_error' && locList.includes('email'))
  ) {
    return 'Format alamat email tidak valid.';
  }

  if (type === 'missing' || /^field required$/i.test(cleanedMsg)) {
    return 'Data wajib diisi belum lengkap.';
  }

  const minLengthMatch = cleanedMsg.match(/at least (\d+) characters?/i);
  if (type === 'string_too_short' || minLengthMatch) {
    const min = minLengthMatch ? minLengthMatch[1] : '8';
    if (locList.includes('password') || locList.includes('new_password')) {
      return `Kata sandi minimal ${min} karakter.`;
    }
    return `Minimal ${min} karakter.`;
  }

  if (type === 'too_long' || /at most \d+ items?/i.test(cleanedMsg)) {
    return 'Jumlah item melebihi batas maksimal yang diizinkan. Kurangi pilihan Anda lalu coba lagi.';
  }

  const maxLengthMatch = cleanedMsg.match(/at most (\d+) characters?/i);
  if (type === 'string_too_long' || maxLengthMatch) {
    const max = maxLengthMatch ? maxLengthMatch[1] : '';
    return max ? `Maksimal ${max} karakter.` : 'Teks melebihi batas panjang maksimal.';
  }

  if (/greater than 0/i.test(cleanedMsg)) {
    return 'Nilai harus lebih besar dari 0.';
  }

  if (/valid number|valid integer/i.test(cleanedMsg)) {
    return 'Format angka tidak valid.';
  }

  return cleanedMsg || null;
}

export function mapHttpStatusMessage(status: number, detail?: unknown): string {
  if (typeof detail === 'string') {
    const trimmed = detail.trim();
    const mappedAuth = RAW_AUTH_DETAIL_MAP[trimmed.toLowerCase()];
    if (mappedAuth) {
      return mappedAuth;
    }
    if (!isRawSystemDetail(trimmed)) {
      return trimmed;
    }
    return getStatusFallback(status);
  }

  if (Array.isArray(detail)) {
    const messages = detail
      .map(translateValidationItem)
      .filter((msg): msg is string => Boolean(msg));
    const unique = Array.from(new Set(messages));
    if (unique.length > 0) {
      return unique.join(' ');
    }
  }

  return getStatusFallback(status);
}

export function normalizeApiError(error: unknown, fallback?: string): string {
  if (
    error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  ) {
    return ABORT_ERROR_MESSAGE;
  }

  if (error instanceof TypeError) {
    return NETWORK_ERROR_MESSAGE;
  }

  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';

  const trimmed = rawMessage.trim();
  if (!trimmed) {
    return fallback ?? DEFAULT_ERROR_MESSAGE;
  }

  if (NETWORK_ERROR_RE.test(trimmed)) {
    return NETWORK_ERROR_MESSAGE;
  }

  const mappedAuth = RAW_AUTH_DETAIL_MAP[trimmed.toLowerCase()];
  if (mappedAuth) {
    return mappedAuth;
  }

  const statusMatch = trimmed.match(RAW_REQUEST_STATUS_RE);
  if (statusMatch) {
    return getStatusFallback(Number(statusMatch[1]));
  }

  if (isRawSystemDetail(trimmed)) {
    const lower = trimmed.toLowerCase();
    if (lower === 'not authenticated' || lower === 'unauthorized') return getStatusFallback(401);
    if (lower === 'forbidden') return getStatusFallback(403);
    if (lower === 'not found') return getStatusFallback(404);
    if (lower === 'payload too large' || lower === 'request entity too large') return getStatusFallback(413);
    if (lower === 'too many requests') return getStatusFallback(429);
    if (
      lower === 'internal server error' ||
      lower === 'bad gateway' ||
      lower === 'service unavailable' ||
      lower === 'gateway timeout' ||
      lower === 'gateway not configured' ||
      lower === 'upstream gateway unavailable'
    ) {
      return getStatusFallback(500);
    }
    return fallback ?? DEFAULT_ERROR_MESSAGE;
  }

  return trimmed;
}
