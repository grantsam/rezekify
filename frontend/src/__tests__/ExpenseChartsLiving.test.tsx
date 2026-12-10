import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ExpenseCharts, PALETTE, resolveCategoryColor } from '../components/ExpenseCharts';
import * as AuthContextModule from '../context/AuthContext';
import * as apiClient from '../services/apiClient';

describe('ExpenseCharts Living SVG & Stability', () => {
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
      { category_id: 'cat-1', category_name: 'Makanan & Minuman', amount: 300000, percentage: 75.0, color: '#10B981' },
      { category_id: 'cat-2', category_name: 'Transportasi', amount: 100000, percentage: 25.0, color: '#06B6D4' },
    ],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: { id: 'charts-user', email: 'charts@example.test', full_name: 'Charts' },
      token: 'charts-token',
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
    });
    vi.spyOn(apiClient, 'getAuthToken').mockReturnValue('charts-token');
  });

  it('locks container height at min-h-[380px] with flex flex-col justify-between', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);

    const { container } = render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });

    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain('min-h-[380px]');
    expect(card.className).toContain('flex');
    expect(card.className).toContain('flex-col');
    expect(card.className).toContain('justify-between');
  });

  it('enforces min-h-[224px] zero-CLS layout lock on both Daily and Monthly chart containers', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint.includes('period=monthly')) return mockMonthlyData;
      return mockDailyData;
    });

    render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });

    const dailyContainer = screen.getByRole('region', {
      name: /Grafik pengeluaran 7 hari terakhir/i,
    });
    expect(dailyContainer.className).toContain('min-h-[224px]');
    expect(dailyContainer.className).toContain('space-y-3');
    expect(dailyContainer.className).toContain('flex');
    expect(dailyContainer.className).toContain('flex-col');
    expect(dailyContainer.className).toContain('justify-between');

    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      expect(screen.getByText('Makanan & Minuman')).toBeInTheDocument();
    });

    const monthlyContainer = screen.getByText('Makanan & Minuman').closest('.grid');
    expect(monthlyContainer).not.toBeNull();
    expect(monthlyContainer?.className).toContain('min-h-[224px]');
    expect(monthlyContainer?.className).toContain('grid');
    expect(monthlyContainer?.className).toContain('flex-1');
  });

  it('renders Daily View with SVG curved area wave, dailyAreaGradient, Y-axis gridlines, and baseline divider', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);

    const { container } = render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });

    // SVG elements
    const svg = container.querySelector('svg[viewBox="0 0 560 160"]');
    expect(svg).toBeInTheDocument();

    const gradient = container.querySelector('linearGradient#dailyAreaGradient');
    expect(gradient).toBeInTheDocument();

    // Area path filled with dailyAreaGradient
    const areaPath = container.querySelector('path[fill="url(#dailyAreaGradient)"]');
    expect(areaPath).toBeInTheDocument();

    // Baseline divider preserved
    const divider = screen.getByTestId('safe-runway-baseline-divider');
    expect(divider).toBeInTheDocument();

    // Safe runway header badge preserved
    const badge = screen.getByTestId('safe-runway-header-badge');
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent(/Batas Aman Harian: Rp 70\.000/i);

    // Verify day labels are semantic interactive buttons
    const minDayBtn = screen.getByRole('button', { name: 'Min' });
    expect(minDayBtn.tagName).toBe('BUTTON');

    // Y-axis ticks present
    expect(screen.getByText('Rp 0')).toBeInTheDocument();

    // Legend present
    expect(screen.getByText('Sesuai Batas')).toBeInTheDocument();
    expect(screen.getByText('Melebihi Batas')).toBeInTheDocument();
  });

  it('renders interactive hover beacon and floating details when hovering daily data points', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);

    const { container } = render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });

    // Find triggerable hover point or chart container
    const chartArea = screen.getByRole('region', { name: /Grafik pengeluaran 7 hari terakhir/i });
    expect(chartArea).toBeInTheDocument();

    // Trigger mouse enter on a day point
    const dayNode = container.querySelector('[data-testid="chart-node-4"]'); // Kam (85000)
    expect(dayNode).toBeInTheDocument();
    if (dayNode) {
      fireEvent.mouseEnter(dayNode);
    }

    await waitFor(() => {
      expect(container.querySelector('[data-testid="living-chart-beacon"]')).toBeInTheDocument();
      expect(screen.getAllByText(/Rp 85\.000/i).length).toBeGreaterThan(0);
    });
  });

  it('centers SVG beacon ping ring using fill-box transformOrigin and respects reduced motion', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);

    const { container } = render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });

    const dayNode = container.querySelector('[data-testid="chart-node-1"]');
    expect(dayNode).toBeInTheDocument();
    fireEvent.mouseEnter(dayNode!);

    await waitFor(() => {
      const pingCircle = container.querySelector('[data-testid="living-chart-beacon"] .animate-ping') as SVGCircleElement | null;
      expect(pingCircle).toBeInTheDocument();
      expect(pingCircle?.style.transformBox).toBe('fill-box');
      expect(pingCircle?.style.transformOrigin).toBe('center');
      expect(pingCircle?.getAttribute('class')).toContain('motion-reduce:animate-none');
    });
  });

  it('renders Monthly View with SVG Donut Ring and category ribbons breakdown', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockMonthlyData);

    const { container } = render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );
    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      expect(screen.getByText('Makanan & Minuman')).toBeInTheDocument();
    });

    // Donut SVG
    const donutSvg = container.querySelector('svg[viewBox="0 0 160 160"]');
    expect(donutSvg).toBeInTheDocument();

    // Center total text
    expect(screen.getByText(/Total/i)).toBeInTheDocument();
    expect(screen.getByText(/400rb|400\.000/i)).toBeInTheDocument();

    // Category items
    expect(screen.getByText('Transportasi')).toBeInTheDocument();
    expect(screen.getByText(/75%/i)).toBeInTheDocument();
    expect(screen.getByText(/25%/i)).toBeInTheDocument();
    expect(screen.getByText(/Rp 300\.000/i)).toBeInTheDocument();
    expect(screen.getByText(/Rp 100\.000/i)).toBeInTheDocument();
  });

  it('keeps container min-h-[380px] stable across tab toggles', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint.includes('period=monthly')) return mockMonthlyData;
      return mockDailyData;
    });

    const { container } = render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });

    const card = container.firstChild as HTMLElement;
    expect(card.className).toContain('min-h-[380px]');

    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      expect(screen.getByText('Makanan & Minuman')).toBeInTheDocument();
    });
    expect(card.className).toContain('min-h-[380px]');

    const dailyBtn = screen.getByRole('tab', { name: /Harian/i });
    fireEvent.click(dailyBtn);

    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });
    expect(card.className).toContain('min-h-[380px]');
  });

  it('decouples backend fallback #64748b to vibrant PALETTE colors in monthly donut and legend', async () => {
    const mockSlateData = {
      period: 'monthly' as const,
      cycle_start_date: '2026-09-01',
      cycle_end_date: '2026-09-19',
      total_spent: 500000,
      items: [
        { category_id: 'c1', category_name: 'Makan', amount: 300000, percentage: 60.0, color: '#64748b' },
        { category_id: 'c2', category_name: 'Transport', amount: 200000, percentage: 40.0, color: '#64748B' },
      ],
    };

    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockSlateData);

    const { container } = render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );
    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      expect(screen.getByText('Makan')).toBeInTheDocument();
    });

    const circles = container.querySelectorAll('svg[viewBox="0 0 160 160"] circle[stroke]');
    const arcCircles = Array.from(circles).filter((c) => c.getAttribute('stroke') !== 'currentColor');
    expect(arcCircles.length).toBe(2);

    expect(arcCircles[0].getAttribute('stroke')?.toLowerCase()).not.toBe('#64748b');
    expect(arcCircles[1].getAttribute('stroke')?.toLowerCase()).not.toBe('#64748b');
    expect(arcCircles[0].getAttribute('stroke')?.toLowerCase()).toBe(PALETTE[0].toLowerCase());
    expect(arcCircles[1].getAttribute('stroke')?.toLowerCase()).toBe(PALETTE[1].toLowerCase());

    expect(resolveCategoryColor('#64748b', 0)).toBe(PALETTE[0]);
    expect(resolveCategoryColor('#64748B', 1)).toBe(PALETTE[1]);
    expect(resolveCategoryColor(null, 2)).toBe(PALETTE[2]);
    expect(resolveCategoryColor(undefined, 3)).toBe(PALETTE[3]);
    expect(resolveCategoryColor('#FF0000', 0)).toBe('#FF0000');
  });

  it('sanitizes SVG curve coordinates when daily items contain only 1 item or 0 expenses', async () => {
    const singleItemDaily = {
      period: 'daily' as const,
      daily_safe_runway: 50000,
      total_spent_in_period: 10000,
      items: [
        { date: '2026-09-19', day_label: 'Sab', amount: 10000, safe_runway_threshold: 50000, is_over_budget: false },
      ],
    };

    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(singleItemDaily);

    const { container } = render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Sab')).toBeInTheDocument();
    });

    const paths = container.querySelectorAll('svg[viewBox="0 0 560 160"] path');
    expect(paths.length).toBeGreaterThan(0);
    paths.forEach((p) => {
      const d = p.getAttribute('d') || '';
      expect(d).not.toBe('');
      expect(d).not.toContain('NaN');
      expect(d).not.toContain('Infinity');
    });
  });

  it('renders dual-meter budget indicators and status badges in monthly breakdown', async () => {
    const mockMonthlyWithBudgets = {
      period: 'monthly' as const,
      cycle_start_date: '2026-09-01',
      cycle_end_date: '2026-09-19',
      total_spent: 2000000,
      items: [
        {
          category_id: 'cat-1',
          category_name: 'Makanan & Minuman',
          amount: 500000,
          percentage: 25.0,
          color: '#10B981',
          budget_limit: 1000000,
          budget_spent_pct: 50.0,
          budget_status: 'HEALTHY' as const,
        },
        {
          category_id: 'cat-2',
          category_name: 'Transportasi',
          amount: 850000,
          percentage: 42.5,
          color: '#06B6D4',
          budget_limit: 1000000,
          budget_spent_pct: 85.0,
          budget_status: 'WARNING' as const,
        },
        {
          category_id: 'cat-3',
          category_name: 'Belanja',
          amount: 550000,
          percentage: 27.5,
          color: '#F59E0B',
          budget_limit: 500000,
          budget_spent_pct: 110.0,
          budget_status: 'OVER_BUDGET' as const,
        },
        {
          category_id: 'cat-4',
          category_name: 'Lain-lain',
          amount: 100000,
          percentage: 5.0,
          color: '#8B5CF6',
          budget_limit: null,
          budget_spent_pct: null,
          budget_status: null,
        },
      ],
    };

    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockMonthlyWithBudgets);

    render(
      <MemoryRouter>
        <ExpenseCharts />
      </MemoryRouter>
    );

    const monthlyBtn = screen.getByRole('tab', { name: /Bulanan/i });
    fireEvent.click(monthlyBtn);

    await waitFor(() => {
      expect(screen.getByText('Makanan & Minuman')).toBeInTheDocument();
    });

    expect(screen.getByText(/Sisa Rp 500\.000/i)).toBeInTheDocument();
    expect(screen.getByText(/Sisa Rp 150\.000/i)).toBeInTheDocument();
    expect(screen.getByText(/Lewat Rp 50\.000/i)).toBeInTheDocument();
    expect(screen.getByText(/Tanpa batas anggaran/i)).toBeInTheDocument();

    const overBudgetFill = screen.getByTestId('budget-progress-fill-cat-3');
    expect(overBudgetFill).toBeInTheDocument();
    expect(overBudgetFill.style.width).toBe('100%');
  });

  it('renders 3-tab toggle including "Arus Kas" and updates URL search param', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDailyData);

    function LocationDisplay() {
      const location = useLocation();
      return <div data-testid="location-search">{location.search}</div>;
    }

    render(
      <MemoryRouter initialEntries={['/']}>
        <ExpenseCharts />
        <LocationDisplay />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Min')).toBeInTheDocument();
    });

    const cashflowBtn = screen.getByRole('tab', { name: /Arus Kas/i });
    expect(cashflowBtn).toBeInTheDocument();
    expect(cashflowBtn).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(cashflowBtn);

    await waitFor(() => {
      expect(cashflowBtn).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('location-search')).toHaveTextContent('period=cashflow');
    });
  });

  it('renders Cashflow View with SVG bi-directional gauge, savings rate, and telemetry cards', async () => {
    const mockCashflow = {
      period: 'cashflow' as const,
      cycle_start_date: '2026-09-01',
      cycle_end_date: '2026-09-19',
      total_income: 10000000,
      total_expense: 6500000,
      net_cashflow: 3500000,
      savings_rate: 35.0,
      status: 'HEALTHY' as const,
    };

    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockCashflow);

    render(
      <MemoryRouter initialEntries={['/?period=cashflow']}>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('cashflow-canvas-container')).toBeInTheDocument();
    });

    expect(
      screen.getByText(/Perbandingan pemasukan vs pengeluaran dan rasio tabungan siklus berjalan/i)
    ).toBeInTheDocument();

    const gauge = screen.getByTestId('cashflow-donut-gauge');
    expect(gauge).toBeInTheDocument();
    expect(screen.getAllByText('Rasio Tabungan').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('center-savings-rate')).toHaveTextContent('35.0%');
    expect(screen.getByText('Surplus')).toBeInTheDocument();

    expect(screen.getAllByText('Pemasukan').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Rp 10.000.000')).toBeInTheDocument();
    expect(screen.getAllByText('Pengeluaran').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Rp 6.500.000')).toBeInTheDocument();

    expect(screen.getByText('Arus Kas Bersih')).toBeInTheDocument();
    expect(screen.getByText('+Rp 3.500.000')).toBeInTheDocument();
    expect(screen.getByText('Sangat Sehat')).toBeInTheDocument();

    expect(screen.getByTestId('savings-rate-progress')).toBeInTheDocument();
  });

  it('renders Deficit Mode with CRITICAL badge "Arus Kas Negatif" and negative cashflow', async () => {
    const mockDeficit = {
      period: 'cashflow' as const,
      cycle_start_date: '2026-09-01',
      cycle_end_date: '2026-09-19',
      total_income: 3000000,
      total_expense: 4500000,
      net_cashflow: -1500000,
      savings_rate: -50.0,
      status: 'CRITICAL' as const,
    };

    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockDeficit);

    render(
      <MemoryRouter initialEntries={['/?period=cashflow']}>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('cashflow-canvas-container')).toBeInTheDocument();
    });

    expect(screen.getByText('Defisit')).toBeInTheDocument();
    expect(screen.getByText('Arus Kas Negatif')).toBeInTheDocument();
    expect(screen.getByTestId('center-savings-rate')).toHaveTextContent('-50.0%');
    expect(screen.getByText(/Rp -1\.500\.000|-Rp 1\.500\.000/)).toBeInTheDocument();
  });

  it('handles zero income and zero expense without division by zero or NaN', async () => {
    const mockZeroCashflow = {
      period: 'cashflow' as const,
      cycle_start_date: '2026-09-01',
      cycle_end_date: '2026-09-19',
      total_income: 0,
      total_expense: 0,
      net_cashflow: 0,
      savings_rate: 0.0,
      status: 'WARNING' as const,
    };

    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockZeroCashflow);

    render(
      <MemoryRouter initialEntries={['/?period=cashflow']}>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('cashflow-canvas-container')).toBeInTheDocument();
    });

    const gauge = screen.getByTestId('cashflow-donut-gauge');
    expect(gauge).toBeInTheDocument();

    const gaugeHtml = gauge.outerHTML;
    expect(gaugeHtml).not.toContain('NaN');
    expect(gaugeHtml).not.toContain('Infinity');

    expect(screen.getByTestId('center-savings-rate')).toHaveTextContent('0.0%');
    expect(screen.getByText('Cukup Seimbang')).toBeInTheDocument();
  });

  it('enforces min-h-[224px] layout lock on Cashflow chart container for zero CLS', async () => {
    const mockCashflow = {
      period: 'cashflow' as const,
      cycle_start_date: '2026-09-01',
      cycle_end_date: '2026-09-19',
      total_income: 8000000,
      total_expense: 4000000,
      net_cashflow: 4000000,
      savings_rate: 50.0,
      status: 'HEALTHY' as const,
    };

    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockCashflow);

    render(
      <MemoryRouter initialEntries={['/?period=cashflow']}>
        <ExpenseCharts />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('cashflow-canvas-container')).toBeInTheDocument();
    });

    const container = screen.getByTestId('cashflow-canvas-container');
    expect(container.className).toContain('min-h-[224px]');
  });
});
