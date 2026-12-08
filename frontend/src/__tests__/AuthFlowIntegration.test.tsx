import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { App } from '../App';
import { clearAuthToken } from '../services/apiClient';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('AuthFlowIntegration', () => {
  beforeAll(async () => {
    await Promise.all([
      import('../pages/AuthPage'),
      import('../components/HeroUIWrapper'),
    ]);
  }, 15_000);

  beforeEach(() => {
    localStorage.clear();
    clearAuthToken();
    vi.restoreAllMocks();
    window.history.pushState({}, '', '/login');
  });

  afterEach(() => {
    window.history.pushState({}, '', '/');
  });

  it('keeps AuthPage mounted and preserves email input when login returns 401 without rendering app-loading-spinner', async () => {
    const loginResponse = deferred<Response>();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/auth/login')) {
        return loginResponse.promise;
      }
      throw new Error(`Unexpected fetch: ${String(url)}`);
    });

    render(<App />);

    const emailInput = await screen.findByPlaceholderText(/nama@email\.com/i, {}, { timeout: 5000 });
    const passwordInput = screen.getByPlaceholderText(/••••••••/i);

    fireEvent.change(emailInput, { target: { value: 'pengguna@rezekify.id' } });
    fireEvent.change(passwordInput, { target: { value: 'SalahSandi123' } });
    fireEvent.click(screen.getByRole('button', { name: /Masuk ke Rezekify/i }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('app-loading-spinner')).not.toBeInTheDocument();
    expect(screen.queryByText(/Memuat sesi Rezekify\.\.\./i)).not.toBeInTheDocument();

    loginResponse.resolve({
      ok: false,
      status: 401,
      json: async () => ({
        detail: 'Email atau kata sandi salah. Periksa kembali lalu coba masuk lagi.',
      }),
    } as Response);

    expect(
      await screen.findByText('Email atau kata sandi salah. Periksa kembali lalu coba masuk lagi.')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('app-loading-spinner')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/nama@email\.com/i)).toHaveValue('pengguna@rezekify.id');
  });

  it('stays on Register tab, displays error banner, and preserves inputs when register returns 400', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        detail: 'Email ini sudah terdaftar. Silakan masuk atau gunakan Lupa Kata Sandi.',
      }),
    } as Response);

    render(<App />);

    const registerTab = await screen.findByRole('button', { name: /Daftar Akun/i }, { timeout: 5000 });
    fireEvent.click(registerTab);

    const nameInput = await screen.findByPlaceholderText(/Nama Lengkap Anda/i);
    const emailInput = screen.getByPlaceholderText(/nama@email\.com/i);
    const passwordInput = screen.getByPlaceholderText(/••••••••/i);

    expect(screen.getByText('Minimal 8 karakter.')).toBeInTheDocument();

    fireEvent.change(nameInput, { target: { value: 'Siti Aminah' } });
    fireEvent.change(emailInput, { target: { value: 'siti@rezekify.id' } });
    fireEvent.change(passwordInput, { target: { value: 'Rahasia123' } });

    fireEvent.click(screen.getByRole('button', { name: /Buat Akun Sekarang/i }));

    expect(
      await screen.findByText('Email ini sudah terdaftar. Silakan masuk atau gunakan Lupa Kata Sandi.')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('app-loading-spinner')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Buat Akun Sekarang/i })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Nama Lengkap Anda/i)).toHaveValue('Siti Aminah');
    expect(screen.getByPlaceholderText(/nama@email\.com/i)).toHaveValue('siti@rezekify.id');
  });

  it('shows session_expired banner when visiting /login?reason=session_expired', async () => {
    window.history.pushState({}, '', '/login?reason=session_expired');

    render(<App />);

    expect(
      await screen.findByText(
        'Sesi Anda telah berakhir. Silakan masuk kembali untuk melanjutkan.',
        {},
        { timeout: 5000 }
      )
    ).toBeInTheDocument();
  });
});
