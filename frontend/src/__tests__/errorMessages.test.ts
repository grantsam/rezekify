import { describe, it, expect } from 'vitest';
import { mapHttpStatusMessage, normalizeApiError } from '../utils/errorMessages';

describe('errorMessages utility', () => {
  describe('normalizeApiError', () => {
    it('maps AbortError to calm Indonesian timeout message', () => {
      const abortErr = new DOMException('The operation was aborted.', 'AbortError');
      expect(normalizeApiError(abortErr)).toBe(
        'Permintaan terlalu lama diproses. Periksa koneksi Anda lalu coba lagi.'
      );

      const errWithAbortName = new Error('Timeout');
      errWithAbortName.name = 'AbortError';
      expect(normalizeApiError(errWithAbortName)).toBe(
        'Permintaan terlalu lama diproses. Periksa koneksi Anda lalu coba lagi.'
      );
    });

    it('maps TypeError and browser fetch failures to offline network message', () => {
      expect(normalizeApiError(new TypeError('Failed to fetch'))).toBe(
        'Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.'
      );
      expect(normalizeApiError(new Error('Failed to fetch'))).toBe(
        'Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.'
      );
      expect(normalizeApiError(new Error('NetworkError when attempting to fetch resource.'))).toBe(
        'Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.'
      );
      expect(normalizeApiError(new Error('Load failed'))).toBe(
        'Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.'
      );
    });

    it('maps raw English status errors and preserves valid Indonesian messages', () => {
      expect(normalizeApiError(new Error('Request failed with status 500'))).toBe(
        'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
      );
      expect(normalizeApiError(new Error('Request failed with status 401'))).toBe(
        'Sesi Anda telah berakhir. Silakan masuk kembali.'
      );
      expect(
        normalizeApiError(new Error('Email atau kata sandi salah. Periksa kembali lalu coba masuk lagi.'))
      ).toBe('Email atau kata sandi salah. Periksa kembali lalu coba masuk lagi.');
    });

    it('uses provided fallback when error has no usable message', () => {
      expect(normalizeApiError(null, 'Gagal memproses.')).toBe('Gagal memproses.');
      expect(normalizeApiError(new Error('   '), 'Gagal memproses.')).toBe('Gagal memproses.');
    });
  });

  describe('mapHttpStatusMessage', () => {
    it('maps standard HTTP fallback codes when detail is missing or raw system default', () => {
      expect(mapHttpStatusMessage(401)).toBe('Sesi Anda telah berakhir. Silakan masuk kembali.');
      expect(mapHttpStatusMessage(401, 'Not authenticated')).toBe(
        'Sesi Anda telah berakhir. Silakan masuk kembali.'
      );
      expect(mapHttpStatusMessage(403, 'Forbidden')).toBe(
        'Akses ditolak. Muat ulang halaman lalu coba lagi.'
      );
      expect(mapHttpStatusMessage(404)).toBe(
        'Data yang diminta tidak ditemukan karena mungkin sudah dihapus atau tautan tidak valid. Muat ulang halaman lalu coba lagi.'
      );
      expect(mapHttpStatusMessage(413)).toBe(
        'Ukuran file melebihi batas maksimal 4,5 MB. Gunakan file yang lebih kecil.'
      );
      expect(mapHttpStatusMessage(429)).toBe(
        'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.'
      );
      expect(mapHttpStatusMessage(500, 'Internal Server Error')).toBe(
        'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
      );
      expect(mapHttpStatusMessage(502, 'Bad Gateway')).toBe(
        'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
      );
      expect(mapHttpStatusMessage(503, 'Service Unavailable')).toBe(
        'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
      );
      expect(mapHttpStatusMessage(504, 'Gateway Timeout')).toBe(
        'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
      );
      expect(mapHttpStatusMessage(503, 'Gateway not configured')).toBe(
        'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
      );
      expect(mapHttpStatusMessage(502, 'Upstream gateway unavailable')).toBe(
        'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
      );
      expect(mapHttpStatusMessage(500, 'Request failed with status 500')).toBe(
        'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
      );
    });

    it('preserves valid Indonesian backend details', () => {
      expect(
        mapHttpStatusMessage(401, 'Email atau kata sandi salah. Periksa kembali lalu coba masuk lagi.')
      ).toBe('Email atau kata sandi salah. Periksa kembali lalu coba masuk lagi.');

      expect(
        mapHttpStatusMessage(
          400,
          'Email ini sudah terdaftar. Silakan masuk atau gunakan Lupa Kata Sandi.'
        )
      ).toBe('Email ini sudah terdaftar. Silakan masuk atau gunakan Lupa Kata Sandi.');
    });

    it('maps adjust-balance backend errors', () => {
      expect(mapHttpStatusMessage(400, 'Saldo sudah sesuai, tidak ada penyesuaian.')).toBe(
        'Saldo sudah sesuai, tidak ada penyesuaian.'
      );
      expect(
        mapHttpStatusMessage(400, 'Rekening nonaktif tidak dapat disesuaikan saldonya.')
      ).toBe('Rekening nonaktif tidak dapat disesuaikan saldonya.');
      expect(mapHttpStatusMessage(404, 'Rekening tidak ditemukan.')).toBe(
        'Rekening tidak ditemukan. Muat ulang halaman lalu coba lagi.'
      );
      expect(normalizeApiError(new Error('Rekening tidak ditemukan.'))).toBe(
        'Rekening tidak ditemukan. Muat ulang halaman lalu coba lagi.'
      );
    });

    it('formats FastAPI/Pydantic validation error arrays without raw JSON', () => {
      const msg = mapHttpStatusMessage(422, [
        { loc: ['body', 'email'], msg: 'value is not a valid email address', type: 'value_error' },
        {
          loc: ['body', 'password'],
          msg: 'String should have at least 8 characters',
          type: 'string_too_short',
        },
      ]);
      expect(msg).toBe('Format alamat email tidak valid. Kata sandi minimal 8 karakter.');

      const customValidatorMsg = mapHttpStatusMessage(422, [
        { msg: 'Value error, Nominal transaksi harus lebih besar dari 0.' },
      ]);
      expect(customValidatorMsg).toBe('Nominal transaksi harus lebih besar dari 0.');

      const emptyObjMsg = mapHttpStatusMessage(422, [{}]);
      expect(emptyObjMsg).toBe('Data yang dikirim tidak valid. Periksa kembali isian Anda.');

      const tooLongMsg = mapHttpStatusMessage(422, [
        {
          type: 'too_long',
          loc: ['body', 'models'],
          msg: 'List should have at most 50 items after validation, not 51',
        },
      ]);
      expect(tooLongMsg).toBe(
        'Jumlah item melebihi batas maksimal yang diizinkan. Kurangi pilihan Anda lalu coba lagi.'
      );
    });
  });
});
