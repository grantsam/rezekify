import React from 'react';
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
      import('../pages/DashboardPage'),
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
      if (String(url).endsWith('/auth/providers')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ google_enabled: false }),
        } as Response;
      }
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
      const loginCalls = vi
        .mocked(globalThis.fetch)
        .mock.calls.filter(([url]) => String(url).endsWith('/auth/login'));
      expect(loginCalls).toHaveLength(1);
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

  it('completes Google OAuth callback on /login?oauth=google_success under React.StrictMode and navigates to /dashboard', async () => {
    window.history.pushState({}, '', '/login?oauth=google_success');

    const jsonResponse = (data: unknown, status = 200) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => data,
      }) as Response;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const target = String(url);
      if (target.endsWith('/auth/providers')) {
        return jsonResponse({ google_enabled: true });
      }
      if (target.endsWith('/auth/refresh')) {
        return jsonResponse({ access_token: 'oauth-strict-token' });
      }
      if (target.endsWith('/auth/me')) {
        return jsonResponse({
          id: 'usr-oauth-1',
          email: 'oauth@rezekify.id',
          full_name: 'Pengguna Google',
        });
      }
      if (target.endsWith('/dashboard/summary')) {
        return jsonResponse({
          total_liquid_cash: 500000,
          vault_locked_cash: 0,
          operational_free_cash: 500000,
          days_remaining: 15,
          daily_safe_runway: 33333,
          health_status: 'HEALTHY',
          upcoming_bills: [],
        });
      }
      if (target.endsWith('/analytics/cashflow-summary')) {
        return jsonResponse({
          period: 'cashflow',
          cycle_start_date: '2026-10-01',
          cycle_end_date: '2026-10-15',
          total_income: 500000,
          total_expense: 0,
          net_cashflow: 500000,
          savings_rate: 100,
          status: 'HEALTHY',
        });
      }
      if (target.includes('/transactions')) {
        return jsonResponse({ items: [], total: 0, page: 1, page_size: 20, total_pages: 0 });
      }
      if (target.endsWith('/accounts') || target.endsWith('/categories') || target.endsWith('/vaults')) {
        return jsonResponse([]);
      }
      if (target.endsWith('/settings')) {
        return jsonResponse({});
      }
      return jsonResponse({});
    });

    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );

    await waitFor(
      () => {
        expect(window.location.pathname).toBe('/dashboard');
      },
      { timeout: 5000 }
    );

    const refreshCalls = fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh'));
    const meCalls = fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/auth/me'));
    expect(refreshCalls).toHaveLength(1);
    expect(meCalls.length).toBeGreaterThanOrEqual(1);
  });

  it('stays on /login with Indonesian error when /auth/refresh returns 401 on /login?oauth=google_success under React.StrictMode', async () => {
    window.history.pushState({}, '', '/login?oauth=google_success');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const target = String(url);
      if (target.endsWith('/auth/providers')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ google_enabled: true }),
        } as Response;
      }
      if (target.endsWith('/auth/refresh')) {
        return {
          ok: false,
          status: 401,
          json: async () => ({ detail: 'Unauthorized' }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${target}`);
    });

    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );

    expect(
      await screen.findByText(
        'Sesi masuk Google tidak ditemukan. Silakan coba masuk kembali.',
        {},
        { timeout: 5000 }
      )
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
    expect(window.location.search).toBe('');

    const refreshCalls = fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh'));
    expect(refreshCalls).toHaveLength(1);
  });

  it('dismisses oauth_error banner when switching to Daftar Akun and does not resurrect it on re-renders under React.StrictMode', async () => {
    window.history.pushState({}, '', '/login?oauth_error=cancelled');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/auth/providers')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ google_enabled: true }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${String(url)}`);
    });

    const { rerender } = render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );

    expect(
      await screen.findByText(
        'Proses masuk dengan Google dibatalkan. Anda dapat mencoba lagi kapan saja.',
        {},
        { timeout: 5000 }
      )
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Daftar Akun/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
    fireEvent.change(screen.getByPlaceholderText(/nama@email\.com/i), {
      target: { value: 'pengguna@rezekify.id' },
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
