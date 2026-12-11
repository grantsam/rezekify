import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { DashboardPage } from '../pages/DashboardPage';
import { App } from '../App';
import { ToastProvider } from '../context/ToastContext';
import * as apiClient from '../services/apiClient';
import * as AuthContextModule from '../context/AuthContext';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('DashboardPage Component', () => {
  const mockLogout = vi.fn();
  const mockUser = {
    id: 'usr-101',
    email: 'user@rezekify.id',
    full_name: 'Budi Santoso',
    telegram_chat_id: 12345,
  };

  const mockSummary = {
    total_liquid_cash: 2500000,
    vault_locked_cash: 500000,
    operational_free_cash: 2000000,
    days_remaining: 20,
    daily_safe_runway: 100000,
    health_status: 'HEALTHY' as const,
    upcoming_bills: [
      {
        name: 'Internet & WiFi',
        target_amount: 350000,
        allocated_amount: 150000,
        target_date: '2026-09-22',
        days_until_due: 4,
      },
    ],
  };

  const mockTransactions = [
    {
      id: 'tx-101',
      description: 'Makan Siang Soto Ayam',
      source_channel: 'WEB_MANUAL',
      transaction_date: '2026-09-18T13:00:00Z',
      ledger_entries: [
        { id: 'le-1', entry_type: 'DEBIT' as const, amount: 25000 },
        { id: 'le-2', entry_type: 'CREDIT' as const, amount: 25000 },
      ],
    },
  ];

  const mockAccounts = [
    { id: 'acc-1', name: 'BCA Utama', account_type: 'BANK' as const, current_balance: 2000000, is_active: true },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    mockLogout.mockReset();
    vi.spyOn(apiClient, 'getAuthToken').mockReturnValue('mock-token');

    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: mockUser,
      token: 'mock-token',
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      register: vi.fn(),
      logout: mockLogout,
    });

    vi.spyOn(apiClient, 'getTransactions').mockImplementation(async () => {
      const res = await apiClient.apiFetch('/transactions');
      if (Array.isArray(res)) {
        return {
          items: res,
          total: res.length,
          page: 1,
          page_size: 20,
          total_pages: 1,
        };
      }
      return res as any;
    });

    vi.spyOn(apiClient, 'getChatMessages').mockImplementation(async () => []);
    vi.spyOn(apiClient, 'submitChatMessage').mockImplementation(async () => ({
      reply: 'Berhasil mencatat pengeluaran bensin Rp 35.000 dari BCA.',
      message_id: 'msg-1',
      transaction: {
        id: 'tx-new',
        description: 'Bensin 35rb BCA',
        amount: 35000,
        account_name: 'BCA Utama',
        category_name: 'Transportasi',
        type: 'EXPENSE',
      },
    }));
  });

  it('shows dashboard failure instead of zero balances or onboarding', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') throw new Error('Dashboard tidak tersedia');
      return [];
    });
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Dashboard tidak tersedia');
    expect(screen.queryByText('Mulai Hitung Batas Aman Harian')).not.toBeInTheDocument();
    expect(screen.queryByText('Batas Aman Harian')).not.toBeInTheDocument();
    expect(screen.queryByText(/Rp\s*0\b/)).not.toBeInTheDocument();
  });

  it('keeps same-session last-good data with retry error', async () => {
    let fail = false;
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') {
        if (fail) throw new Error('Pembaruan dashboard gagal');
        return mockSummary;
      }
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint.startsWith('/analytics')) return null;
      return [];
    });
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    await screen.findByText('Batas Aman Harian');
    expect(screen.getByText(/Diperbarui/)).toBeInTheDocument();
    fail = true;
    fireEvent.click(screen.getByRole('button', { name: /muat ulang data ringkasan/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pembaruan dashboard gagal');
    expect(screen.getAllByText(/Rp\s*100\.000/)[0]).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /coba lagi/i }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
  });

  it('awaits mutation refresh and updates chart trigger once', async () => {
    const summaryRefresh = deferred<typeof mockSummary>();
    const ledgerRefresh = deferred<typeof mockTransactions>();
    let refreshing = false;
    const fetch = vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return refreshing ? summaryRefresh.promise : mockSummary;
      if (endpoint === '/transactions') return refreshing ? ledgerRefresh.promise : mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint.startsWith('/analytics/spending-breakdown')) {
        return { period: 'daily', daily_safe_runway: 100000, total_spent_in_period: 0, items: [] };
      }
      if (endpoint === '/analytics/cashflow-summary') return null;
      return [];
    });
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    const input = await screen.findByPlaceholderText(/Ketik mutasi/i);
    await waitFor(() => expect(screen.queryByTestId('expense-charts-skeleton')).not.toBeInTheDocument());
    const chartRequests = () => fetch.mock.calls.filter(([path]) => path === '/analytics/spending-breakdown?period=daily').length;
    const initialCharts = chartRequests();
    refreshing = true;
    fireEvent.change(input, { target: { value: 'Bensin 35rb BCA' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    await waitFor(() => expect(fetch.mock.calls.filter(([path]) => path === '/dashboard/summary')).toHaveLength(2));
    // Input tetap bisa diketik saat mutasi diproses (aria-busy, bukan disabled);
    // tombol muat ulang tetap terkunci sampai refresh selesai.
    expect(input).toBeEnabled();
    expect(input).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: /muat ulang data ringkasan/i })).toBeDisabled();
    expect(chartRequests()).toBe(initialCharts);
    await act(async () => summaryRefresh.resolve({ ...mockSummary, daily_safe_runway: 90000 }));
    expect(input).toBeEnabled();
    expect(input).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: /muat ulang data ringkasan/i })).toBeDisabled();
    expect(chartRequests()).toBe(initialCharts + 1);
    await act(async () => ledgerRefresh.resolve(mockTransactions));
    expect(input).toBeEnabled();
    expect(input).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByRole('button', { name: /muat ulang data ringkasan/i })).toBeEnabled();
    expect(chartRequests()).toBe(initialCharts + 1);
    expect(screen.getAllByText(/Rp\s*90\.000/)[0]).toBeInTheDocument();
  });

  it('distinguishes ledger loading failure from deletion errors and retries', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      return [];
    });
    vi.mocked(apiClient.getTransactions).mockRejectedValueOnce(new Error('Ledger tidak tersedia'));
    render(<MemoryRouter initialEntries={['/dashboard?view=ledger']}><DashboardPage /></MemoryRouter>);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Gagal Memuat Transaksi');
    expect(alert).not.toHaveTextContent('Gagal Menghapus Transaksi');
    fireEvent.click(within(alert).getByRole('button', { name: /coba lagi/i }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('renders dashboard with navigation shell and overview cockpit', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint.startsWith('/transactions')) return mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories' || endpoint === '/vaults') return [];
      if (endpoint.includes('/analytics/spending-breakdown')) {
        return { period: 'daily', daily_safe_runway: 100000, total_spent_in_period: 25000, items: [] };
      }
      return null;
    });

    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    expect(screen.getAllByText(/Rezekify/i)[0]).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
      expect(screen.getAllByText(/Rp 100\.000/i)[0]).toBeInTheDocument();
      expect(screen.getByText(/Internet & WiFi/i)).toBeInTheDocument();
    });
  });

  it('switches views between Ringkasan, Riwayat Transaksi, and Vaults', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint.startsWith('/transactions')) return mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories' || endpoint === '/vaults') return [];
      if (endpoint === '/vaults') return [];
      if (endpoint.includes('/analytics/spending-breakdown')) {
        return { period: 'daily', daily_safe_runway: 100000, total_spent_in_period: 0, items: [] };
      }
      return null;
    });

    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
    });

    // Switch to Riwayat Transaksi
    const ledgerNavBtn = screen.getAllByRole('button', { name: /Riwayat Transaksi/i })[0];
    fireEvent.click(ledgerNavBtn);

    await waitFor(() => {
      expect(screen.getAllByText('Riwayat Transaksi').length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Makan Siang Soto Ayam/i)[0]).toBeInTheDocument();
    });

    // Switch to Rencana Dana
    const vaultsNavBtn = screen.getAllByRole('button', { name: /Rencana Dana/i })[0];
    fireEvent.click(vaultsNavBtn);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Tambah Pos Dana/i })).toBeInTheDocument();
    });

    // Switch to Asisten AI
    const chatNavBtn = screen.getAllByRole('button', { name: /Asisten AI/i })[0];
    fireEvent.click(chatNavBtn);

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/tanya atau catat keuangan/i)).toBeInTheDocument();
    });
  });

  it('navigates to AIChatView via sidebar and handles chat submission', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint.startsWith('/transactions')) return mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories' || endpoint === '/vaults') return [];
      if (endpoint.includes('/analytics/spending-breakdown')) {
        return { period: 'daily', daily_safe_runway: 100000, total_spent_in_period: 35000, items: [] };
      }
      return null;
    });

    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
    });

    const chatNavBtn = screen.getAllByRole('button', { name: /Asisten AI/i })[0];
    fireEvent.click(chatNavBtn);

    // Should switch to AIChatView
    const omniInput = await screen.findByPlaceholderText(/tanya atau catat keuangan/i);
    fireEvent.change(omniInput, { target: { value: 'Makan siang 35rb Gopay' } });
    expect(omniInput).toHaveValue('Makan siang 35rb Gopay');

    // Submit the message
    const sendBtn = screen.getByRole('button', { name: /Kirim pesan/i });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(screen.getByText(/Berhasil mencatat pengeluaran bensin Rp 35\.000/i)).toBeInTheDocument();
    });
  });

  it('opens and closes AccountModal from capsule strip Tambah Rekening and existing account edit action', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint.startsWith('/transactions')) return mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories' || endpoint === '/vaults') return [];
      if (endpoint.includes('/analytics/spending-breakdown')) {
        return { period: 'daily', daily_safe_runway: 100000, total_spent_in_period: 0, items: [] };
      }
      return null;
    });

    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
    });

    const openBtn = screen.getByRole('button', { name: /Tambah Rekening/i });
    fireEvent.click(openBtn);

    const modalTitle = await screen.findByRole('heading', { name: /Tambah Rekening/i });
    expect(modalTitle).toBeInTheDocument();

    const closeBtn = await screen.findByRole('button', { name: 'Close' });
    fireEvent.click(closeBtn);

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: /Tambah Rekening/i })).not.toBeInTheDocument();
    });

    // Clicking existing account capsule opens AccountModal in edit mode
    fireEvent.click(screen.getByRole('button', { name: /Ubah rekening BCA Utama/i }));
    expect(await screen.findByRole('heading', { name: /Ubah Rekening/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Nama Rekening/i)).toHaveValue('BCA Utama');
  });

  it('opens SettingsModal from sidebar Pengaturan button', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint.startsWith('/transactions')) return mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories' || endpoint === '/vaults') return [];
      if (endpoint === '/categories') return [];
      if (endpoint === '/vaults') return [];
      if (endpoint === '/settings') {
        return {
          telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
          ai: {
            is_custom_ai_enabled: false,
            provider: 'SYSTEM',
            protocol: null,
            base_url: null,
            model: 'gemini-2.5-flash',
            has_api_key: false,
          },
        };
      }
      return {};
    });

    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    const settingsBtn = screen.getAllByRole('button', { name: /Pengaturan/i })[0];
    fireEvent.click(settingsBtn);

    await waitFor(() => {
      expect(screen.getByText('Pengaturan Akun & Sistem')).toBeInTheDocument();
    });
  });

  it('mounts Ledger view on initial load when ?view=ledger is present in URL', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint.startsWith('/transactions')) return mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories' || endpoint === '/vaults') return [];
      if (endpoint === '/categories') return [];
      if (endpoint === '/vaults') return [];
      if (endpoint.includes('/analytics/spending-breakdown')) {
        return { period: 'daily', daily_safe_runway: 100000, total_spent_in_period: 0, items: [] };
      }
      return null;
    });

    render(
      <MemoryRouter initialEntries={['/dashboard?view=ledger']}>
        <DashboardPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getAllByText('Riwayat Transaksi').length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Makan Siang Soto Ayam/i)[0]).toBeInTheDocument();
    });
  });

  it('updates URL search params when switching view while preserving existing params like period', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint.startsWith('/transactions')) return mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories' || endpoint === '/vaults') return [];
      if (endpoint === '/categories') return [];
      if (endpoint === '/vaults') return [];
      if (endpoint.includes('/analytics/spending-breakdown')) {
        return { period: 'monthly', total_spent: 0, items: [] };
      }
      return null;
    });

    function LocationProbe() {
      const location = useLocation();
      return <span data-testid="url-search-probe">{location.search}</span>;
    }

    render(
      <MemoryRouter initialEntries={['/dashboard?period=monthly']}>
        <DashboardPage />
        <LocationProbe />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('url-search-probe')).toHaveTextContent('?period=monthly');
    });

    const ledgerNavBtn = screen.getAllByRole('button', { name: /Riwayat Transaksi/i })[0];
    fireEvent.click(ledgerNavBtn);

    await waitFor(() => {
      const search = screen.getByTestId('url-search-probe').textContent;
      const params = new URLSearchParams(search || '');
      expect(params.get('view')).toBe('ledger');
      expect(params.get('period')).toBe('monthly');
    });
  });

  it('navigates back to Overview when clicking back button in AIChatView', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint.startsWith('/transactions')) return mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories' || endpoint === '/vaults') return [];
      if (endpoint.includes('/analytics/spending-breakdown')) {
        return { period: 'daily', daily_safe_runway: 100000, total_spent_in_period: 35000, items: [] };
      }
      return null;
    });

    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
    });

    const chatNavBtn = screen.getAllByRole('button', { name: /Asisten AI/i })[0];
    fireEvent.click(chatNavBtn);

    const backBtn = await screen.findByRole('button', { name: /kembali ke ringkasan/i });
    fireEvent.click(backBtn);

    await waitFor(() => {
      expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
    });
  });

  it('uses overflow-x-clip on outer cockpit root and narrowed layout transitions on AppLayout and Sidebar', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint.startsWith('/analytics')) return null;
      return [];
    });

    const { container } = render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
    });

    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveClass('overflow-x-clip');
    expect(root).not.toHaveClass('overflow-hidden');

    const sidebar = container.querySelector('aside');
    expect(sidebar).not.toBeNull();
    expect(sidebar).toHaveClass('transition-[width,padding]', 'duration-200', 'ease-out');
    expect(sidebar).not.toHaveClass('transition-all');

    const mainColumn = sidebar?.nextElementSibling as HTMLElement | null;
    expect(mainColumn).not.toBeNull();
    expect(mainColumn).toHaveClass('transition-[padding]', 'duration-200', 'ease-out');
    expect(mainColumn).not.toHaveClass('transition-all');
  });

  it('navigates to /login?reason=logged_out on logout and shows toast on transaction delete', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string, options?: any) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint.startsWith('/transactions') && options?.method === 'DELETE') {
        return { detail: 'deleted' };
      }
      if (endpoint.startsWith('/transactions')) return mockTransactions;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories' || endpoint === '/vaults') return [];
      return null;
    });

    function LocationProbe() {
      const location = useLocation();
      return <span data-testid="logout-location">{location.pathname + location.search}</span>;
    }

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/dashboard?view=ledger']}>
          <DashboardPage />
          <LocationProbe />
        </MemoryRouter>
      </ToastProvider>
    );

    const deleteButtons = await screen.findAllByRole('button', { name: /Hapus transaksi/i });
    fireEvent.click(deleteButtons[0]);
    fireEvent.click(await screen.findByRole('button', { name: /Hapus Transaksi/i }));

    await waitFor(() => {
      expect(
        screen.getByText('Transaksi dihapus. Saldo rekening telah dikembalikan.')
      ).toBeInTheDocument();
    });

    const logoutBtn = screen.getAllByRole('button', { name: /Keluar/i })[0];
    fireEvent.click(logoutBtn);

    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('logout-location')).toHaveTextContent('/login?reason=logged_out');
    });
  });

  it('renders chat view inside framed main container with full-height flex chain instead of edge-to-edge p-0', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint.startsWith('/analytics')) return null;
      return [];
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/dashboard?view=chat']}>
        <DashboardPage />
      </MemoryRouter>
    );

    await screen.findByPlaceholderText(/tanya atau catat keuangan/i);

    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveClass('min-h-[var(--vvh,100dvh)]');

    const main = screen.getByRole('main');
    expect(main).toHaveClass('max-w-7xl', 'mx-auto', 'flex-1', 'min-h-0', 'px-4', 'sm:px-6', 'lg:px-8');
    expect(main).not.toHaveClass('p-0', 'max-w-none');

    const motionWrapper = main.querySelector('[data-testid="chat-feed-column"]')?.closest('.w-full.flex-1');
    expect(motionWrapper).toHaveClass('flex-1', 'min-h-0', 'flex', 'flex-col');
  });
});

describe('App Component Auth Gating', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders loading spinner when auth is loading', () => {
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: true,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
    });

    render(<App />);
    expect(screen.getByText(/Memuat sesi Rezekify\.\.\./i)).toBeInTheDocument();
  });

  it('keeps /login route mounted without app-loading-spinner even when isLoading is true', async () => {
    window.history.pushState({}, '', '/login');
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: true,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
    });

    try {
      render(<App />);
      expect(
        await screen.findByRole('button', { name: /Masuk ke Rezekify/i }, { timeout: 5000 })
      ).toBeInTheDocument();
      expect(screen.queryByTestId('app-loading-spinner')).not.toBeInTheDocument();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('renders landing page with entry buttons when user visits root route', () => {
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
    });

    render(<App />);
    expect(screen.getByRole('button', { name: /Masuk/i })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Buat Akun Gratis/i }).length).toBeGreaterThan(0);
  });

  it('renders brand and app when user visits application', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(null);
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: { id: '1', email: 'a@b.com', full_name: 'Alex' },
      token: 'valid-token',
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByText(/Rezekify/i)[0]).toBeInTheDocument();
    });
  });
});
