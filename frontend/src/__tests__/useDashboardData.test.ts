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
import { useDashboardData } from '../hooks/useDashboardData';
import * as apiClient from '../services/apiClient';
import { DashboardSummaryResponse, Account, Vault, Category } from '../types/api';

describe('useDashboardData', () => {
  const mockSummary: DashboardSummaryResponse = {
    total_liquid_cash: 2500000,
    vault_locked_cash: 500000,
    operational_free_cash: 2000000,
    days_remaining: 20,
    daily_safe_runway: 100000,
    health_status: 'HEALTHY',
    upcoming_bills: [],
  };

  const mockAccounts: Account[] = [
    { id: 'acc-1', name: 'BCA Utama', account_type: 'BANK', current_balance: 2000000, is_active: true },
  ];

  const mockVaults: Vault[] = [
    {
      id: 'v-1',
      name: 'Darurat',
      vault_type: 'SAVINGS',
      target_amount: 10000000,
      allocated_amount: 5000000,
      is_locked: false,
    },
  ];

  const mockCategories: Category[] = [
    { id: 'cat-1', name: 'Makan', category_type: 'EXPENSE' },
  ];

  let auth: authContext.AuthContextType;
  beforeEach(() => {
    vi.restoreAllMocks();
    auth = activeAuth();
    apiClient.setAuthToken(auth.token!);
    vi.spyOn(authContext, 'useAuth').mockImplementation(() => auth);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });
  afterEach(() => { vi.useRealTimers(); apiClient.clearAuthToken(); });

  function mockSnapshot() {
    return vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/categories') return mockCategories;
      if (endpoint === '/vaults') return mockVaults;
      throw new Error(`Unexpected endpoint ${endpoint}`);
    });
  }

  // Every batch owns four separately controlled endpoint responses.
  function queueSnapshot(fetchSpy: ReturnType<typeof mockSnapshot>) {
    const requests = Array.from({ length: 4 }, () => deferred<unknown>());
    for (const request of requests) fetchSpy.mockImplementationOnce(() => request.promise);
    return {
      succeed: (summary = mockSummary) => {
        [summary, mockAccounts, mockCategories, mockVaults].forEach((value, i) => requests[i].resolve(value));
      },
      fail: () => {
        requests[0].resolve(mockSummary);
        requests[1].reject(new Error('Accounts unavailable'));
        requests[2].resolve(mockCategories);
        requests[3].resolve(mockVaults);
      },
    };
  }

  it('retains last good snapshot with explicit endpoint error', async () => {
    const fetchSpy = mockSnapshot();
    fetchSpy.mockRejectedValueOnce(new Error('Summary unavailable'));
    const { result } = renderHook(() => useDashboardData({ autoFetch: false }));
    expect(result.current.isLoading).toBe(false);
    await act(async () => { await result.current.loadData(); });
    expect(result.current.error).toBe('Summary unavailable');
    expect(result.current.hasLoaded).toBe(false);
    expect(result.current.accounts).toEqual([]);
    expect(result.current.lastUpdatedAt).toBeNull();
    expect(result.current.refreshKey).toBe(0);

    await act(async () => { await result.current.refreshAll(); });
    const accepted = result.current;
    const failed = queueSnapshot(fetchSpy);
    let refresh!: Promise<void>;
    act(() => { refresh = result.current.refreshAll(); });
    await act(async () => { failed.fail(); await refresh; });
    expect(result.current.error).toBe('Accounts unavailable');
    expect(result.current.hasLoaded).toBe(true);
    expect(result.current.summary).toBe(accepted.summary);
    expect(result.current.accounts).toBe(accepted.accounts);
    expect(result.current.categories).toBe(accepted.categories);
    expect(result.current.vaults).toBe(accepted.vaults);
    expect(result.current.lastUpdatedAt).toBe(accepted.lastUpdatedAt);
    expect(result.current.refreshKey).toBe(accepted.refreshKey);
    expect(result.current.isLoading).toBe(false);
  });

  it.each(['/dashboard/summary', '/accounts', '/categories', '/vaults'])('rejects a malformed %s snapshot without publishing partial data', async (invalidEndpoint) => {
    mockSnapshot().mockImplementation(async (endpoint) => {
      if (endpoint === invalidEndpoint) return null;
      return endpoint === '/dashboard/summary' ? mockSummary : [];
    });
    const { result } = renderHook(() => useDashboardData());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.hasLoaded).toBe(false);
    expect(result.current.summary).toBeNull();
    expect(result.current.error).toBeTruthy();
    expect(result.current.lastUpdatedAt).toBeNull();
  });

  it('accepts successful empty arrays as a loaded snapshot without initial chart bump', async () => {
    mockSnapshot().mockImplementation(async (endpoint) => endpoint === '/dashboard/summary' ? mockSummary : []);
    const { result } = renderHook(() => useDashboardData());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.hasLoaded).toBe(true);
    expect(result.current.accounts).toEqual([]);
    expect(result.current.categories).toEqual([]);
    expect(result.current.vaults).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.refreshKey).toBe(0);
    await act(async () => { await result.current.refreshAll(); });
    expect(result.current.refreshKey).toBe(1);
  });

  it('waits for post-mutation fetches during an older request', async () => {
    const firstMutation = deferred<Vault>();
    const secondMutation = deferred<{ detail: string }>();
    vi.spyOn(apiClient, 'toggleVaultLock').mockReturnValue(firstMutation.promise);
    vi.spyOn(apiClient, 'deleteVault').mockReturnValue(secondMutation.promise);
    const fetchSpy = mockSnapshot();
    const older = queueSnapshot(fetchSpy);
    const { result } = renderHook(() => useDashboardData());
    const afterFirst = queueSnapshot(fetchSpy);
    const afterSecond = queueSnapshot(fetchSpy);
    let first!: Promise<void>, second!: Promise<void>;
    let firstDone = false, secondDone = false;
    act(() => {
      first = result.current.handleToggleVaultLock('v-1').then(() => { firstDone = true; });
      second = result.current.handleDeleteVault('v-2').then(() => { secondDone = true; });
    });
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    await act(async () => { firstMutation.resolve(mockVaults[0]); });
    expect(fetchSpy).toHaveBeenCalledTimes(8);
    await act(async () => { secondMutation.resolve({ detail: 'Deleted' }); });
    expect(fetchSpy).toHaveBeenCalledTimes(12);
    await act(async () => { older.succeed(); });
    expect(firstDone).toBe(false);
    expect(secondDone).toBe(false);
    expect(result.current.summary).toBeNull();
    expect(result.current.isLoading).toBe(true);
    const newestSummary = { ...mockSummary, daily_safe_runway: 75000 };
    await act(async () => { afterSecond.succeed(newestSummary); await second; });
    expect(firstDone).toBe(false);
    expect(result.current.summary).toEqual(newestSummary);
    const accepted = result.current;
    await act(async () => { afterFirst.succeed(); await first; });
    expect(result.current.summary).toBe(accepted.summary);
    expect(result.current.lastUpdatedAt).toBe(accepted.lastUpdatedAt);
    expect(result.current.refreshKey).toBe(1);
    expect(result.current.isLoading).toBe(false);
  });

  it.each(['same-user', 'different-user'])('ignores prior-session completions after logout and relogin (%s)', async (identity) => {
    const fetchSpy = mockSnapshot();
    const { result, rerender } = renderHook(() => useDashboardData());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const oldSuccess = queueSnapshot(fetchSpy);
    const oldFailure = queueSnapshot(fetchSpy);
    let success!: Promise<void>, failure!: Promise<void>;
    act(() => { success = result.current.refreshAll(); failure = result.current.refreshAll(); });
    auth = { ...auth, user: null, token: null, isAuthenticated: false };
    apiClient.clearAuthToken();
    rerender();
    expect(result.current.summary).toBeNull();
    expect(result.current.accounts).toEqual([]);
    expect(result.current.hasLoaded).toBe(false);
    expect(result.current.lastUpdatedAt).toBeNull();
    expect(result.current.refreshKey).toBe(0);
    auth = activeAuth();
    if (identity === 'different-user') auth.user = { ...auth.user!, id: 'user-2' };
    apiClient.setAuthToken(auth.token!);
    const current = queueSnapshot(fetchSpy);
    rerender();
    await act(async () => { oldSuccess.succeed(); await success; oldFailure.fail(); await failure; });
    expect(result.current.summary).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.vaultError).toBeNull();
    expect(result.current.isLoading).toBe(true);
    expect(result.current.lastUpdatedAt).toBeNull();
    expect(result.current.refreshKey).toBe(0);
    await act(async () => { current.succeed(); });
    expect(result.current.hasLoaded).toBe(true);
    expect(result.current.refreshKey).toBe(0);
  });

  it.each(['success', 'failure'] as const)('ignores %s after credentials are cleared without a rerender', async (outcome) => {
    const fetchSpy = mockSnapshot();
    const pending = queueSnapshot(fetchSpy);
    const { result } = renderHook(() => useDashboardData());
    const before = result.current;
    apiClient.clearAuthToken();
    await act(async () => { outcome === 'success' ? pending.succeed() : pending.fail(); });
    expect(result.current).toBe(before);
  });

  it('does not fetch while unauthenticated or after unmount', async () => {
    const fetchSpy = mockSnapshot();
    auth = { ...auth, user: null, token: null, isAuthenticated: false };
    const { result, unmount } = renderHook(() => useDashboardData());
    expect(result.current.isLoading).toBe(false);
    await act(async () => { await result.current.refreshAll(); });
    expect(fetchSpy).not.toHaveBeenCalled();
    unmount();
    await act(async () => { await result.current.refreshAll(); });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ignores pending completions and refresh callbacks after unmount', async () => {
    const fetchSpy = mockSnapshot();
    const pending = queueSnapshot(fetchSpy);
    const { result, unmount } = renderHook(() => useDashboardData());
    const before = result.current;
    unmount();
    await act(async () => { pending.succeed(); await before.refreshAll(); });
    expect(result.current).toBe(before);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it.each(['success', 'failure'] as const)('ignores old vault mutation %s after relogin', async (outcome) => {
    const fetchSpy = mockSnapshot();
    const mutation = deferred<any>();
    vi.spyOn(apiClient, 'toggleVaultLock').mockReturnValue(mutation.promise);
    const { result, rerender } = renderHook(() => useDashboardData({ autoFetch: false }));
    let pending!: Promise<Vault | null>;
    act(() => { pending = result.current.handleToggleVaultLock('v-1'); });
    auth = { ...auth, user: null, token: null, isAuthenticated: false };
    rerender();
    auth = activeAuth();
    rerender();
    await act(async () => {
      if (outcome === 'success') mutation.resolve(mockVaults[0]);
      else mutation.reject(new Error('Old mutation failure'));
      await pending;
    });
    expect(result.current.vaultError).toBeNull();
    expect(result.current.refreshKey).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refreshes on visible focus and poll without initial chart bump', async () => {
    vi.useFakeTimers();
    const fetchSpy = mockSnapshot();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const { result, unmount } = renderHook(() => useDashboardData());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.refreshKey).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchSpy).toHaveBeenCalledTimes(8);
    expect(result.current.refreshKey).toBe(1);
    visibility.mockReturnValue('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchSpy).toHaveBeenCalledTimes(8);
    visibility.mockReturnValue('visible');
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(fetchSpy).toHaveBeenCalledTimes(12);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(fetchSpy).toHaveBeenCalledTimes(12);
    await act(async () => { await result.current.refreshAll(); });
    expect(fetchSpy).toHaveBeenCalledTimes(16);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchSpy).toHaveBeenCalledTimes(16);
  });

  it('disables polling at zero while keeping visible focus refresh and safe background failures', async () => {
    vi.useFakeTimers();
    const fetchSpy = mockSnapshot();
    const { result } = renderHook(() => useDashboardData({ pollIntervalMs: 0 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    const accepted = result.current;
    fetchSpy.mockRejectedValueOnce(new Error('Background failure'));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(result.current.error).toBe('Background failure');
    expect(result.current.summary).toBe(accepted.summary);
    expect(result.current.lastUpdatedAt).toBe(accepted.lastUpdatedAt);
    expect(result.current.refreshKey).toBe(0);
    expect(result.current.isLoading).toBe(false);
  });

  it('loads summary, accounts, vaults, and categories on mount', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/vaults') return mockVaults;
      if (endpoint === '/categories') return mockCategories;
      return null;
    });

    const { result } = renderHook(() => useDashboardData());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.summary).toEqual(mockSummary);
      expect(result.current.accounts).toEqual(mockAccounts);
      expect(result.current.vaults).toEqual(mockVaults);
      expect(result.current.categories).toEqual(mockCategories);
    });
  });

  it('triggers refreshAll and updates refreshKey counter', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/vaults') return mockVaults;
      if (endpoint === '/categories') return mockCategories;
      return null;
    });

    const { result } = renderHook(() => useDashboardData({ autoFetch: false }));

    expect(result.current.refreshKey).toBe(0);

    await act(async () => {
      await result.current.refreshAll();
    });

    expect(result.current.refreshKey).toBe(1);
    expect(result.current.summary).toEqual(mockSummary);
  });

  it('handles toggle vault lock successfully and refreshes data', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/vaults') return mockVaults;
      if (endpoint === '/categories') return mockCategories;
      return null;
    });

    const toggleSpy = vi.spyOn(apiClient, 'toggleVaultLock').mockResolvedValue({
      ...mockVaults[0],
      is_locked: true,
    });

    const { result } = renderHook(() => useDashboardData({ autoFetch: false }));

    await act(async () => {
      await result.current.handleToggleVaultLock('v-1');
    });

    expect(toggleSpy).toHaveBeenCalledWith('v-1');
    expect(result.current.vaultError).toBeNull();
  });

  it('captures vault lock failure in vaultError state', async () => {
    vi.spyOn(apiClient, 'toggleVaultLock').mockRejectedValue(new Error('Koneksi lock gagal'));

    const { result } = renderHook(() => useDashboardData({ autoFetch: false }));

    await act(async () => {
      await result.current.handleToggleVaultLock('v-1');
    });

    expect(result.current.vaultError).toBe('Koneksi lock gagal');

    act(() => {
      result.current.clearVaultError();
    });
    expect(result.current.vaultError).toBeNull();
  });

  it('handles delete vault successfully and handles error when delete fails', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/vaults') return mockVaults;
      if (endpoint === '/categories') return mockCategories;
      return null;
    });

    const deleteSpy = vi.spyOn(apiClient, 'deleteVault').mockResolvedValue({ detail: 'Deleted' });

    const { result } = renderHook(() => useDashboardData({ autoFetch: false }));

    await act(async () => {
      await result.current.handleDeleteVault('v-1');
    });

    expect(deleteSpy).toHaveBeenCalledWith('v-1');
    expect(result.current.vaultError).toBeNull();

    // Now test failure
    vi.spyOn(apiClient, 'deleteVault').mockRejectedValue(new Error('Gagal delete vault'));

    await act(async () => {
      await result.current.handleDeleteVault('v-1');
    });

    expect(result.current.vaultError).toBe('Gagal delete vault');
  });

  it('does not reuse data across hook mounts', async () => {
    const fetchSpy = vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/vaults') return mockVaults;
      if (endpoint === '/categories') return mockCategories;
      return null;
    });

    const { result: firstHook, unmount } = renderHook(() => useDashboardData());

    await waitFor(() => {
      expect(firstHook.current.isLoading).toBe(false);
      expect(firstHook.current.summary).toEqual(mockSummary);
    });

    expect(fetchSpy).toHaveBeenCalledTimes(4);

    unmount();

    const { result: secondHook } = renderHook(() => useDashboardData());
    expect(secondHook.current.summary).toBeNull();
    expect(secondHook.current.accounts).toEqual([]);

    await waitFor(() => {
      expect(secondHook.current.isLoading).toBe(false);
    });

    expect(secondHook.current.summary).toEqual(mockSummary);
    expect(secondHook.current.accounts).toEqual(mockAccounts);
    expect(secondHook.current.categories).toEqual(mockCategories);
    expect(secondHook.current.vaults).toEqual(mockVaults);
    expect(fetchSpy).toHaveBeenCalledTimes(8);
  });

  it('exposes lastUpdatedAt after a successful fresh load', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint === '/dashboard/summary') return mockSummary;
      if (endpoint === '/accounts') return mockAccounts;
      if (endpoint === '/vaults') return mockVaults;
      if (endpoint === '/categories') return mockCategories;
      return null;
    });

    const { result } = renderHook(() => useDashboardData({ autoFetch: false }));

    expect(result.current.lastUpdatedAt).toBeNull();

    await act(async () => {
      await result.current.loadData();
    });

    expect(result.current.lastUpdatedAt).toBeGreaterThan(0);
  });

  it('polls for fresh data while the tab is visible', async () => {
    vi.useFakeTimers();
    try {
      const fetchSpy = vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
        if (endpoint === '/dashboard/summary') return mockSummary;
        if (endpoint === '/accounts') return mockAccounts;
        if (endpoint === '/vaults') return mockVaults;
        if (endpoint === '/categories') return mockCategories;
        return null;
      });

      renderHook(() => useDashboardData({ pollIntervalMs: 1000 }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const callsAfterMount = fetchSpy.mock.calls.length;
      expect(callsAfterMount).toBeGreaterThan(0);

      // 61s later the 30s cache is expired and the poll triggers a refetch
      await act(async () => {
        await vi.advanceTimersByTimeAsync(61_000);
      });

      expect(fetchSpy.mock.calls.length).toBeGreaterThan(callsAfterMount);
    } finally {
      vi.useRealTimers();
    }
  });
});
