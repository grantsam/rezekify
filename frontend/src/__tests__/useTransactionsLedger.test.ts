import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as authContext from '../context/AuthContext';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const activeAuth = (): authContext.AuthContextType => ({
  user: { id: 'user-1', email: 'test@example.com', full_name: 'Test User' },
  token: 'test-token', isAuthenticated: true, isLoading: false,
  login: vi.fn(), register: vi.fn(), logout: vi.fn(),
});
import { useTransactionsLedger } from '../hooks/useTransactionsLedger';
import * as apiClient from '../services/apiClient';
import { PaginatedTransactionsResponse, Transaction } from '../types/api';

describe('useTransactionsLedger', () => {
  const dummyTransactions: Transaction[] = [
    {
      id: 'tx-1',
      description: 'Makan Siang',
      source_channel: 'WEB_MANUAL',
      transaction_date: '2026-09-24T12:00:00Z',
      ledger_entries: [],
    },
    {
      id: 'tx-2',
      description: 'Beli Kopi',
      source_channel: 'WEB_MANUAL',
      transaction_date: '2026-09-24T15:00:00Z',
      ledger_entries: [],
    },
  ];

  const dummyPaginatedRes: PaginatedTransactionsResponse = {
    items: dummyTransactions,
    total: 2,
    page: 1,
    page_size: 20,
    total_pages: 1,
  };

  let auth: authContext.AuthContextType;
  beforeEach(() => {
    vi.restoreAllMocks();
    auth = activeAuth();
    apiClient.setAuthToken(auth.token!);
    vi.spyOn(authContext, 'useAuth').mockImplementation(() => auth);
  });
  afterEach(() => apiClient.clearAuthToken());

  it('retains last good snapshot with explicit endpoint error', async () => {
    const fetchSpy = vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyPaginatedRes);
    const { result } = renderHook(() => useTransactionsLedger());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const accepted = result.current;
    fetchSpy.mockRejectedValueOnce(new Error('Ledger unavailable'));
    await act(async () => { await result.current.loadTransactions(); });
    expect(result.current.error).toBe('Ledger unavailable');
    expect(result.current.transactions).toBe(accepted.transactions);
    expect(result.current.pagination).toBe(accepted.pagination);
    expect(result.current.isLoading).toBe(false);
    fetchSpy.mockResolvedValueOnce({ ...dummyPaginatedRes, items: [], total: 0 });
    await act(async () => { await result.current.loadTransactions(); });
    expect(result.current.transactions).toEqual([]);
    expect(result.current.pagination.total).toBe(0);
    expect(result.current.error).toBeNull();
  });

  it.each([null, {}, { items: [], total: -1, page: 1, total_pages: 1 }])('rejects malformed transaction responses: %j', async (response) => {
    vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(response as any);
    const { result } = renderHook(() => useTransactionsLedger());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.error).toBeTruthy();
    expect(result.current.transactions).toEqual([]);
  });

  it.each(['success', 'failure'] as const)('ignores stale filter response %s and finally while the newest request loads', async (outcome) => {
    const older = deferred<PaginatedTransactionsResponse>();
    const newer = deferred<PaginatedTransactionsResponse>();
    const fetchSpy = vi.spyOn(apiClient, 'getTransactions')
      .mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { result } = renderHook(() => useTransactionsLedger());
    act(() => { result.current.handleParamsChange({ search: 'kopi', page: 1 }); });
    expect(fetchSpy).toHaveBeenLastCalledWith({ search: 'kopi', page: 1 });
    await act(async () => {
      if (outcome === 'success') older.resolve(dummyPaginatedRes);
      else older.reject(new Error('Old filter failed'));
    });
    expect(result.current.transactions).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(true);
    await act(async () => { newer.resolve({ ...dummyPaginatedRes, items: [dummyTransactions[1]], total: 1 }); });
    expect(result.current.transactions).toEqual([dummyTransactions[1]]);
    expect(result.current.pagination.total).toBe(1);
    expect(result.current.isLoading).toBe(false);
  });

  it('does not let a late filter response overwrite the newest accepted page', async () => {
    const older = deferred<PaginatedTransactionsResponse>();
    vi.spyOn(apiClient, 'getTransactions').mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ ...dummyPaginatedRes, items: [dummyTransactions[1]], total: 1 });
    const { result } = renderHook(() => useTransactionsLedger());
    await act(async () => { result.current.handleParamsChange({ search: 'kopi' }); });
    const accepted = result.current;
    await act(async () => { older.resolve(dummyPaginatedRes); });
    expect(result.current.transactions).toBe(accepted.transactions);
    expect(result.current.pagination).toBe(accepted.pagination);
    expect(result.current.error).toBeNull();
  });

  it.each(['same-user', 'different-user'])('ignores prior-session completions after logout and relogin (%s)', async (identity) => {
    const oldSuccess = deferred<PaginatedTransactionsResponse>();
    const oldFailure = deferred<PaginatedTransactionsResponse>();
    const fresh = deferred<PaginatedTransactionsResponse>();
    const fetchSpy = vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyPaginatedRes);
    const { result, rerender } = renderHook(() => useTransactionsLedger());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    fetchSpy.mockReturnValueOnce(oldSuccess.promise).mockReturnValueOnce(oldFailure.promise).mockReturnValueOnce(fresh.promise);
    let success!: Promise<void>, failure!: Promise<void>;
    act(() => {
      result.current.handleParamsChange({ search: 'private user-1 search' });
      success = Promise.resolve();
      failure = result.current.loadTransactions();
    });
    auth = { ...auth, user: null, token: null, isAuthenticated: false };
    apiClient.clearAuthToken();
    rerender();
    expect(result.current.transactions).toEqual([]);
    expect(result.current.pagination.total).toBe(0);
    expect(result.current.filters.search).toBeUndefined();
    auth = activeAuth();
    if (identity === 'different-user') auth.user = { ...auth.user!, id: 'user-2' };
    apiClient.setAuthToken(auth.token!);
    rerender();
    await act(async () => {
      oldSuccess.resolve(dummyPaginatedRes); await success;
      oldFailure.reject(new Error('Old session failed')); await failure;
    });
    expect(result.current.transactions).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(true);
    await act(async () => { fresh.resolve(dummyPaginatedRes); });
    expect(result.current.transactions).toEqual(dummyTransactions);
  });

  it.each(['success', 'failure'] as const)('ignores ledger %s after credentials are cleared without rerender', async (outcome) => {
    const pending = deferred<PaginatedTransactionsResponse>();
    vi.spyOn(apiClient, 'getTransactions').mockReturnValue(pending.promise);
    const { result } = renderHook(() => useTransactionsLedger());
    const before = result.current;
    apiClient.clearAuthToken();
    await act(async () => {
      if (outcome === 'success') pending.resolve(dummyPaginatedRes);
      else pending.reject(new Error('Expired'));
    });
    expect(result.current).toBe(before);
  });

  it('does not fetch while unauthenticated or after unmount', async () => {
    const fetchSpy = vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyPaginatedRes);
    auth = { ...auth, user: null, token: null, isAuthenticated: false };
    const { result, unmount } = renderHook(() => useTransactionsLedger());
    await act(async () => { await result.current.loadTransactions(); });
    expect(fetchSpy).not.toHaveBeenCalled();
    unmount();
    await act(async () => { await result.current.loadTransactions(); });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ignores pending requests and load callbacks after unmount', async () => {
    const pending = deferred<PaginatedTransactionsResponse>();
    const fetchSpy = vi.spyOn(apiClient, 'getTransactions').mockReturnValue(pending.promise);
    const { result, unmount } = renderHook(() => useTransactionsLedger());
    const before = result.current;
    unmount();
    await act(async () => { pending.resolve(dummyPaginatedRes); await before.loadTransactions(); });
    expect(result.current).toBe(before);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'failure'] as const)('ignores stale transaction deletion %s after relogin', async (outcome) => {
    const deletion = deferred<unknown>();
    vi.spyOn(apiClient, 'apiFetch').mockReturnValue(deletion.promise);
    const fetchSpy = vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyPaginatedRes);
    const { result, rerender } = renderHook(() => useTransactionsLedger({ autoFetch: false }));
    let pending!: Promise<boolean>;
    act(() => { pending = result.current.deleteTransaction('tx-1'); });
    auth = { ...auth, user: null, token: null, isAuthenticated: false };
    rerender();
    auth = activeAuth();
    rerender();
    await act(async () => {
      if (outcome === 'success') deletion.resolve({});
      else deletion.reject(new Error('Old deletion failed'));
      expect(await pending).toBe(false);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.isDeleting).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('loads transactions on mount when autoFetch is true (default)', async () => {
    vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyPaginatedRes);

    const { result } = renderHook(() => useTransactionsLedger());

    await waitFor(() => {
      expect(result.current.transactions).toEqual(dummyTransactions);
      expect(result.current.pagination.total).toBe(2);
      expect(result.current.isLoading).toBe(false);
    });

    expect(apiClient.getTransactions).toHaveBeenCalledTimes(1);
  });

  it('handles array transaction response (legacy fallback)', async () => {
    vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyTransactions as any);

    const { result } = renderHook(() => useTransactionsLedger());

    await waitFor(() => {
      expect(result.current.transactions).toEqual(dummyTransactions);
      expect(result.current.pagination.total).toBe(2);
      expect(result.current.pagination.page).toBe(1);
    });
  });

  it('handles pagination changes via handlePageChange', async () => {
    const getTransactionsSpy = vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyPaginatedRes);

    const { result } = renderHook(() => useTransactionsLedger({ autoFetch: false }));

    act(() => {
      result.current.handlePageChange(2);
    });

    await waitFor(() => {
      expect(getTransactionsSpy).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
      expect(result.current.filters.page).toBe(2);
    });
  });

  it('handles filter param updates via handleParamsChange', async () => {
    const getTransactionsSpy = vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyPaginatedRes);

    const { result } = renderHook(() => useTransactionsLedger({ autoFetch: false }));

    act(() => {
      result.current.handleParamsChange({ page: 1, page_size: 10, search: 'kopi' });
    });

    await waitFor(() => {
      expect(getTransactionsSpy).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, page_size: 10, search: 'kopi' })
      );
      expect(result.current.filters.search).toBe('kopi');
      expect(result.current.filters.page_size).toBe(10);
    });
  });

  it('deletes transaction successfully and reloads list', async () => {
    vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyPaginatedRes);
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({ detail: 'Deleted' });

    const { result } = renderHook(() => useTransactionsLedger({ autoFetch: false }));

    let success: boolean | undefined;
    await act(async () => {
      success = await result.current.deleteTransaction('tx-1');
    });

    expect(success).toBe(true);
    expect(apiFetchSpy).toHaveBeenCalledWith('/transactions/tx-1', { method: 'DELETE' });
    expect(result.current.error).toBeNull();
    expect(result.current.isDeleting).toBe(false);
  });

  it('sets error state when deleteTransaction fails', async () => {
    vi.spyOn(apiClient, 'getTransactions').mockResolvedValue(dummyPaginatedRes);
    vi.spyOn(apiClient, 'apiFetch').mockRejectedValue(new Error('Network error on delete'));

    const { result } = renderHook(() => useTransactionsLedger({ autoFetch: false }));

    let success: boolean | undefined;
    await act(async () => {
      success = await result.current.deleteTransaction('tx-1');
    });

    expect(success).toBe(false);
    expect(result.current.error).toBe('Network error on delete');
    expect(result.current.isDeleting).toBe(false);

    act(() => {
      result.current.clearError();
    });
    expect(result.current.error).toBeNull();
  });

  it('handles fetch error gracefully', async () => {
    vi.spyOn(apiClient, 'getTransactions').mockRejectedValue(new Error('Failed to fetch'));

    const { result } = renderHook(() => useTransactionsLedger());

    await waitFor(() => {
      expect(result.current.error).toBe('Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.');
      expect(result.current.transactions).toEqual([]);
      expect(result.current.isLoading).toBe(false);
    });
  });
});
