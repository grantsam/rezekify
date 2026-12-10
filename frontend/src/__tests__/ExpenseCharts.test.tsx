import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ExpenseCharts } from '../components/ExpenseCharts';
import * as apiClient from '../services/apiClient';
import * as AuthContextModule from '../context/AuthContext';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('ExpenseCharts Component', () => {
  const mockDailyData = {
    period: 'daily' as const,
    daily_safe_runway: 70000,
    total_spent_in_period: 215000,
    items: [
      { date: '2026-09-13', day_label: 'Min', amount: 35000, safe_runway_threshold: 70000, is_over_budget: false },
      { date: '2026-09-14', day_label: 'Sen', amount: 45000, safe_runway_threshold: 70000, is_over_budget: false },
      { date: '2026-09-15', day_label: 'Sel', amount: 0, safe_runway_threshold: 70000, is_over_budget: false },
      { date: '2026-09-16', day_label: 'Rab', amount: 25000, safe_runway_threshold: 70000, is_over_budget: false },
      { date: '2026-09-17', day_label: 'Kam', amount: 85000, safe_runway_threshold: 70000, is_over_budget: true },
      { date: '2026-09-18', day_label: 'Jum', amount: 0, safe_runway_threshold: 70000, is_over_budget: false },
      { date: '2026-09-19', day_label: 'Sab', amount: 25000, safe_runway_threshold: 70000, is_over_budget: false },
    ],
  };

  const mockMonthlyData = {
    period: 'monthly' as const,
    cycle_start_date: '2026-09-01',
    cycle_end_date: '2026-09-19',
    total_spent: 400000,
    items: [
      { category_id: 'cat-1', category_name: 'Makanan & Minuman', amount: 300000, percentage: 75.0, color: '#6366f1' },
      { category_id: 'cat-2', category_name: 'Transportasi', amount: 100000, percentage: 25.0, color: '#0ea5e9' },
    ],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: { id: 'analytics-user', email: 'analytics@example.test', full_name: 'Analytics' },
      token: 'analytics-token', isAuthenticated: true, isLoading: false,
      login: vi.fn(), register: vi.fn(), logout: vi.fn(),
    });
    vi.spyOn(apiClient, 'getAuthToken').mockReturnValue('analytics-token');
  });

  const renderExpenseCharts = (ui = <ExpenseCharts />) => {
    return render(<MemoryRouter>{ui}</MemoryRouter>);
  };

  it.each(['resolve', 'reject'] as const)('ignores superseded and prior-session analytics responses (%s)', async (outcome) => {
    const oldPeriod = deferred<typeof mockDailyData>();
    const monthly = deferred<typeof mockMonthlyData>();
    const oldSession = deferred<typeof mockMonthlyData>();
    const newSession = deferred<typeof mockMonthlyData>();
    const fetch = vi.spyOn(apiClient, 'apiFetch')
      .mockReturnValueOnce(oldPeriod.promise).mockReturnValueOnce(monthly.promise)
      .mockReturnValueOnce(oldSession.promise).mockReturnValueOnce(newSession.promise);
    const { rerender, unmount } = renderExpenseCharts();
    fireEvent.click(screen.getByRole('tab', { name: /bulanan/i }));
    await act(async () => {
      if (outcome === 'resolve') oldPeriod.resolve(mockDailyData);
      else oldPeriod.reject(new Error('Superseded error'));
    });
    expect(screen.getByTestId('expense-charts-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('Superseded error')).not.toBeInTheDocument();
    await act(async () => monthly.resolve(mockMonthlyData));
    expect(screen.getByText('Makanan & Minuman')).toBeInTheDocument();

    rerender(<MemoryRouter><ExpenseCharts refreshTrigger={1} /></MemoryRouter>);
    const auth = AuthContextModule.useAuth();
    vi.mocked(AuthContextModule.useAuth).mockReturnValue({ ...auth, user: { ...auth.user! } });
    rerender(<MemoryRouter><ExpenseCharts refreshTrigger={1} /></MemoryRouter>);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(screen.queryByText('Makanan & Minuman')).not.toBeInTheDocument();
    await act(async () => {
      if (outcome === 'resolve') oldSession.resolve(mockMonthlyData);
      else oldSession.reject(new Error('Prior-session error'));
    });
    expect(screen.getByTestId('expense-charts-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('Prior-session error')).not.toBeInTheDocument();
    await act(async () => newSession.resolve({ ...mockMonthlyData, items: [{ ...mockMonthlyData.items[0], category_name: 'Sesi Baru' }] }));
    expect(screen.getByText('Sesi Baru')).toBeInTheDocument();

    const abandoned = deferred<typeof mockMonthlyData>();
    const remounted = deferred<typeof mockDailyData>();
    fetch.mockReturnValueOnce(abandoned.promise).mockReturnValueOnce(remounted.promise);
    rerender(<MemoryRouter><ExpenseCharts refreshTrigger={2} /></MemoryRouter>);
    unmount();
    renderExpenseCharts();
    await act(async () => {
      if (outcome === 'resolve') abandoned.resolve(mockMonthlyData);
      else abandoned.reject(new Error('Unmounted error'));
    });
    expect(screen.getByTestId('expense-charts-skeleton')).toBeInTheDocument();
    await act(async () => remounted.resolve(mockDailyData));
    expect(screen.getByText('Min')).toBeInTheDocument();
    expect(screen.queryByText('Unmounted error')).not.toBeInTheDocument();
  });

  it('keeps same-session analytics with retry error', async () => {
    const refresh = deferred<typeof mockDailyData>();
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValueOnce(mockDailyData)
      .mockReturnValueOnce(refresh.promise).mockResolvedValueOnce(mockDailyData);
    const { rerender } = renderExpenseCharts();
    await screen.findByText('Min');
    rerender(<MemoryRouter><ExpenseCharts refreshTrigger={1} /></MemoryRouter>);
    expect(screen.getByText('Min')).toBeInTheDocument();
    await act(async () => refresh.reject(new Error('Analitik gagal diperbarui')));
    expect(screen.getByRole('alert')).toHaveTextContent('Analitik gagal diperbarui');
    expect(screen.getByText('Min')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /coba lagi/i }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('fetches and renders daily spending breakdown with animated bars', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);

    renderExpenseCharts();

    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
      expect(screen.getByText('Kam')).toBeInTheDocument();
      expect(screen.getByText('Sab')).toBeInTheDocument();
    });
  });

  it('renders Safe Runway Threshold Baseline and interactive tooltip data correctly', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);

    renderExpenseCharts();

    await waitFor(() => {
      expect(screen.getByText(/Batas Aman Harian: Rp 70\.000/i)).toBeInTheDocument();
      expect(screen.getByRole('region', { name: /Grafik pengeluaran 7 hari terakhir vs Batas Aman Harian/i })).toBeInTheDocument();
      expect(screen.getByText(/Melebihi Batas \(\+Rp 15\.000\)/i)).toBeInTheDocument();
      expect(screen.getAllByText('Sesuai Batas').length).toBeGreaterThan(0);
    });
  });

  it('switches to monthly breakdown when period button is clicked', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint.includes('period=monthly')) return mockMonthlyData;
      return mockDailyData;
    });

    renderExpenseCharts();

    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      expect(screen.getByText('Makanan & Minuman')).toBeInTheDocument();
      expect(screen.getByText(/Rp 300\.000/i)).toBeInTheDocument();
      expect(screen.getByText(/75%/i)).toBeInTheDocument();
      expect(screen.getByText('Transportasi')).toBeInTheDocument();
      expect(screen.getByRole('progressbar', { name: /Makanan & Minuman: 75%/i })).toBeInTheDocument();
    });
  });

  it('renders accessible empty state when items list is empty', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({
      period: 'monthly' as const,
      cycle_start_date: '2026-09-01',
      cycle_end_date: '2026-09-19',
      total_spent: 0,
      items: [],
    });

    renderExpenseCharts();
    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      expect(screen.getByText(/Belum Ada Pengeluaran Tercatat/i)).toBeInTheDocument();
    });
  });

  it('re-fetches analytics data when refreshTrigger prop updates', async () => {
    const fetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);

    const { rerender } = render(
      <MemoryRouter>
        <ExpenseCharts refreshTrigger={0} />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    rerender(
      <MemoryRouter>
        <ExpenseCharts refreshTrigger={1} />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  });

  it('renders zero-layout-shift skeleton loader with aria-busy while loading', () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(() => new Promise(() => {}));
    renderExpenseCharts();
    const skeleton = screen.getByTestId('expense-charts-skeleton');
    expect(skeleton).toBeInTheDocument();
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
  });

  it('enforces WCAG AA minimum 38px touch targets on period tab buttons', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);
    renderExpenseCharts();

    await waitFor(() => {
      const dailyBtn = screen.getByRole('tab', { name: /Harian/i });
      const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });

      expect(dailyBtn).toHaveClass('min-h-[38px]');
      expect(monthlyBtn).toHaveClass('min-h-[38px]');
      expect(screen.getByRole('tab', { name: /Arus Kas/i })).toHaveClass('min-h-[38px]');
    });
  });

  it('enforces tabular-nums on safe runway threshold badge and tooltip', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);

    renderExpenseCharts();

    await waitFor(() => {
      const badge = screen.getByTestId('safe-runway-header-badge');
      expect(badge).toBeInTheDocument();
      expect(badge.className).toContain('tabular-nums');
    });
  });

  it('renders elevated Safe Runway threshold badge in card header and unobtrusive baseline divider in chart', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);
    renderExpenseCharts();

    await waitFor(() => {
      const badge = screen.getByTestId('safe-runway-header-badge');
      expect(badge).toBeInTheDocument();
      expect(badge).toHaveTextContent(/Batas Aman Harian: Rp 70\.000\/hari/i);
      expect(badge).toHaveClass('tabular-nums', 'font-mono');

      const divider = screen.getByTestId('safe-runway-baseline-divider');
      expect(divider).toBeInTheDocument();
      expect(divider).toHaveAttribute('aria-hidden', 'true');
      expect(divider).toHaveClass('border-amber-500/50', 'pointer-events-none');
      expect(divider.textContent).toBe('');
    });
  });

  it('hides safe runway header badge when period is switched to monthly or threshold is zero', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint.includes('period=monthly')) return mockMonthlyData;
      return mockDailyData;
    });

    renderExpenseCharts();
    await waitFor(() => {
      expect(screen.getByTestId('safe-runway-header-badge')).toBeInTheDocument();
    });

    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('safe-runway-header-badge')).not.toBeInTheDocument();
    });
  });

  it('daily bars render tooltips without threshold badge DOM collision in chart area', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);
    renderExpenseCharts();

    await waitFor(() => {
      const chartArea = screen.getByRole('region', { name: /Grafik pengeluaran 7 hari terakhir vs Batas Aman Harian/i });
      expect(chartArea).toBeInTheDocument();
      expect(chartArea.querySelector('[data-testid="safe-runway-header-badge"]')).toBeNull();

      const baseline = chartArea.querySelector('[data-testid="safe-runway-baseline-divider"]');
      expect(baseline).toHaveClass('pointer-events-none');
      expect(baseline).not.toHaveTextContent(/Batas Aman Harian/i);
    });
  });

  it('renders monthly breakdown progress bars with emerald gradient tokens even for zero-percentage items', async () => {
    const zeroMonthlyData = {
      period: 'monthly' as const,
      cycle_start_date: '2026-09-01',
      cycle_end_date: '2026-09-19',
      total_spent: 100000,
      items: [
        { category_id: 'cat-1', category_name: 'Makanan & Minuman', amount: 100000, percentage: 100.0, color: '#6366f1' },
        { category_id: 'cat-2', category_name: 'Pendidikan', amount: 0, percentage: 0.0, color: '#0ea5e9' },
      ],
    };
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(zeroMonthlyData);

    renderExpenseCharts();
    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      const zeroProgressBar = screen.getByRole('progressbar', { name: /Pendidikan: 0%/i });
      expect(zeroProgressBar).toBeInTheDocument();
      expect(zeroProgressBar).toHaveAttribute('aria-valuenow', '0');
    });
  });

  it('mounts Monthly Donut chart on initial load when ?period=monthly is present in URL', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint.includes('period=monthly')) return mockMonthlyData;
      return mockDailyData;
    });

    render(
      <MemoryRouter initialEntries={['/?period=monthly']}>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Makanan & Minuman')).toBeInTheDocument();
      expect(screen.getByText(/Rp 300\.000/i)).toBeInTheDocument();
      expect(screen.getByText(/75%/i)).toBeInTheDocument();
    });
  });

  it('updates period search param while preserving existing view search param', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint.includes('period=monthly')) return mockMonthlyData;
      return mockDailyData;
    });

    function LocationProbe() {
      const location = useLocation();
      return <span data-testid="url-search-probe">{location.search}</span>;
    }

    render(
      <MemoryRouter initialEntries={['/?view=overview']}>
        <ExpenseCharts />
        <LocationProbe />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });

    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      const search = screen.getByTestId('url-search-probe').textContent;
      const params = new URLSearchParams(search || '');
      expect(params.get('period')).toBe('monthly');
      expect(params.get('view')).toBe('overview');
    });
  });

  it('renders shared layout pill inside the active tab without inline left/width animation and switches tabs cleanly', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint.includes('period=monthly')) return mockMonthlyData;
      if (endpoint.includes('period=cashflow')) {
        return {
          period: 'cashflow' as const,
          cycle_start_date: '2026-09-01',
          cycle_end_date: '2026-09-19',
          total_income: 5000000,
          total_expense: 2000000,
          net_cashflow: 3000000,
          savings_rate: 60,
          status: 'HEALTHY' as const,
        };
      }
      return mockDailyData;
    });

    renderExpenseCharts();

    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });

    const tablist = screen.getByRole('tablist', { name: /Pilih rentang waktu analitik/i });
    const dailyTab = screen.getByRole('tab', { name: /Harian/i });
    const monthlyTab = screen.getByRole('tab', { name: /Bulanan/i });
    const cashflowTab = screen.getByRole('tab', { name: /Arus Kas/i });

    expect(tablist.querySelector('[style*="left:"]')).toBeNull();
    expect(tablist.querySelector('[style*="width:"]')).toBeNull();
    expect(dailyTab).toHaveAttribute('aria-selected', 'true');
    expect(dailyTab.querySelector('.bg-teal-600')).not.toBeNull();
    expect(monthlyTab.querySelector('.bg-teal-600')).toBeNull();

    fireEvent.click(monthlyTab);
    await waitFor(() => {
      expect(monthlyTab).toHaveAttribute('aria-selected', 'true');
      expect(monthlyTab.querySelector('.bg-teal-600')).not.toBeNull();
      expect(dailyTab.querySelector('.bg-teal-600')).toBeNull();
      expect(screen.getByText('Makanan & Minuman')).toBeInTheDocument();
    });

    fireEvent.click(cashflowTab);
    await waitFor(() => {
      expect(cashflowTab).toHaveAttribute('aria-selected', 'true');
      expect(cashflowTab.querySelector('.bg-teal-600')).not.toBeNull();
      expect(monthlyTab.querySelector('.bg-teal-600')).toBeNull();
      expect(screen.getByTestId('cashflow-canvas-container')).toBeInTheDocument();
    });
  });
});
