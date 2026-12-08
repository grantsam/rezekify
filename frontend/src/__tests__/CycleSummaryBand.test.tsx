import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CycleSummaryBand } from '../components/CycleSummaryBand';
import { CashflowSummaryResponse } from '../types/api';
import * as apiClient from '../services/apiClient';
import * as AuthContextModule from '../context/AuthContext';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('CycleSummaryBand', () => {
  const mockCashflow: CashflowSummaryResponse = {
    period: 'cashflow',
    cycle_start_date: '2026-10-25',
    cycle_end_date: '2026-11-24',
    total_income: 8500000,
    total_expense: 4200000,
    net_cashflow: 4300000,
    savings_rate: 50.6,
    status: 'HEALTHY',
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: { id: 'cycle-user', email: 'cycle@example.test', full_name: 'Cycle' },
      token: 'cycle-token', isAuthenticated: true, isLoading: false,
      login: vi.fn(), register: vi.fn(), logout: vi.fn(),
    });
    vi.spyOn(apiClient, 'getAuthToken').mockReturnValue('cycle-token');
  });

  it('renders cycle income, expense, and net with status label', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue(mockCashflow);

    render(<CycleSummaryBand onOpenCashflowTab={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Pemasukan')).toBeInTheDocument();
    });
    expect(screen.getByText('Pengeluaran')).toBeInTheDocument();
    expect(screen.getByText('Selisih')).toBeInTheDocument();
    expect(screen.getByText('Aman')).toBeInTheDocument();
    expect(screen.getByText('Rasio tabungan 50.6%')).toBeInTheDocument();
  });

  it('shows loading for null cashflow and explicit failure on rejection', async () => {
    const fetch = vi.spyOn(apiClient, 'apiFetch').mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('Arus kas tidak tersedia')).mockResolvedValueOnce(mockCashflow);
    const { rerender } = render(<CycleSummaryBand />);
    await act(async () => {});
    expect(screen.getByRole('status', { name: /memuat arus kas/i })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('cycle-summary-band-skeleton')).toBeInTheDocument();
    expect(screen.queryByText(/Rp\s*0\b/)).not.toBeInTheDocument();
    rerender(<CycleSummaryBand refreshTrigger={1} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Arus kas tidak tersedia');
    expect(screen.queryByTestId('cycle-summary-band-skeleton')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /coba lagi/i }));
    expect(await screen.findByText('Pemasukan')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each(['resolve', 'reject'] as const)('ignores superseded and prior-session analytics responses (%s)', async (outcome) => {
    const oldRequest = deferred<CashflowSummaryResponse>();
    const current = deferred<CashflowSummaryResponse>();
    const oldSession = deferred<CashflowSummaryResponse>();
    const newSession = deferred<CashflowSummaryResponse>();
    const fetch = vi.spyOn(apiClient, 'apiFetch').mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(current.promise).mockReturnValueOnce(oldSession.promise).mockReturnValueOnce(newSession.promise);
    const { rerender, unmount } = render(<CycleSummaryBand />);
    rerender(<CycleSummaryBand refreshTrigger={1} />);
    await act(async () => {
      if (outcome === 'resolve') oldRequest.resolve(mockCashflow);
      else oldRequest.reject(new Error('Superseded error'));
    });
    expect(screen.getByTestId('cycle-summary-band-skeleton')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => current.resolve(mockCashflow));
    expect(screen.getByText('Rasio tabungan 50.6%')).toBeInTheDocument();
    rerender(<CycleSummaryBand refreshTrigger={2} />);
    const auth = AuthContextModule.useAuth();
    vi.mocked(AuthContextModule.useAuth).mockReturnValue({ ...auth, user: { ...auth.user! } });
    rerender(<CycleSummaryBand refreshTrigger={2} />);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(screen.queryByText('Rasio tabungan 50.6%')).not.toBeInTheDocument();
    await act(async () => {
      if (outcome === 'resolve') oldSession.resolve(mockCashflow);
      else oldSession.reject(new Error('Prior-session error'));
    });
    expect(screen.getByTestId('cycle-summary-band-skeleton')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => newSession.resolve({ ...mockCashflow, savings_rate: 25 }));
    expect(screen.getByText('Rasio tabungan 25%')).toBeInTheDocument();
    const abandoned = deferred<CashflowSummaryResponse>();
    const remounted = deferred<CashflowSummaryResponse>();
    fetch.mockReturnValueOnce(abandoned.promise).mockReturnValueOnce(remounted.promise);
    rerender(<CycleSummaryBand refreshTrigger={3} />);
    unmount();
    render(<CycleSummaryBand />);
    await act(async () => {
      if (outcome === 'resolve') abandoned.resolve(mockCashflow);
      else abandoned.reject(new Error('Unmounted error'));
    });
    expect(screen.getByTestId('cycle-summary-band-skeleton')).toBeInTheDocument();
    await act(async () => remounted.resolve({ ...mockCashflow, savings_rate: 10 }));
    expect(screen.getByText('Rasio tabungan 10%')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps same-session cashflow with retry error', async () => {
    const refresh = deferred<CashflowSummaryResponse>();
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValueOnce(mockCashflow)
      .mockReturnValueOnce(refresh.promise).mockResolvedValueOnce(mockCashflow);
    const { rerender } = render(<CycleSummaryBand />);
    await screen.findByText('Pemasukan');
    rerender(<CycleSummaryBand refreshTrigger={1} />);
    expect(screen.getByText('Rasio tabungan 50.6%')).toBeInTheDocument();
    await act(async () => refresh.reject(new Error('Arus kas gagal diperbarui')));
    expect(screen.getByRole('alert')).toHaveTextContent('Arus kas gagal diperbarui');
    expect(screen.getByText('Rasio tabungan 50.6%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /coba lagi/i }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('shows warning tone for a deficit cycle', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({
      ...mockCashflow,
      status: 'CRITICAL',
      net_cashflow: -500000,
    });

    render(<CycleSummaryBand />);

    await waitFor(() => {
      expect(screen.getByText('Kritis')).toBeInTheDocument();
    });
  });
});
