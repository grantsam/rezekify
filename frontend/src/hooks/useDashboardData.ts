import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { DashboardSummaryResponse, Account, Vault, Category } from '../types/api';
import { apiFetch, getAuthToken, toggleVaultLock, deleteVault } from '../services/apiClient';
import { useAuth } from '../context/AuthContext';
import { normalizeApiError } from '../utils/errorMessages';

export interface UseDashboardDataOptions {
  autoFetch?: boolean;
  /** Background poll interval while the tab is visible (ms). 0 disables polling. */
  pollIntervalMs?: number;
}

const BACKGROUND_THROTTLE_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 60_000;

/**
 * Session-local dashboard snapshot and vault mutations.
 * ponytail: local request ownership covers focus/poll/mutation races; add a query library only if background sync grows beyond these hooks.
 */
export function useDashboardData(options: UseDashboardDataOptions = {}) {
  const { autoFetch = true, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS } = options;
  const { user, token, isAuthenticated } = useAuth();
  // Profile identity changes on every login, including same-user/same-token login.
  const session = useMemo(() => ({ active: false }), [user, token, isAuthenticated]);
  const [snapshot, setSnapshot] = useState<{
    summary: DashboardSummaryResponse | null;
    accounts: Account[];
    vaults: Vault[];
    categories: Category[];
  }>({ summary: null, accounts: [], vaults: [], categories: [] });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const requestVersion = useRef(0);
  const mutationVersion = useRef(0);
  const inFlight = useRef<Promise<void> | null>(null);
  const lastSuccess = useRef<number | null>(null);
  const skipNextFreshBump = useRef(autoFetch);

  useLayoutEffect(() => {
    session.active = Boolean(user && token && isAuthenticated && getAuthToken());
    ++requestVersion.current;
    ++mutationVersion.current;
    inFlight.current = null;
    lastSuccess.current = null;
    skipNextFreshBump.current = autoFetch;
    setSnapshot({ summary: null, accounts: [], vaults: [], categories: [] });
    setIsLoading(false);
    setError(null);
    setVaultError(null);
    setRefreshKey(0);
    setLastUpdatedAt(null);
    return () => {
      session.active = false;
      ++requestVersion.current;
      ++mutationVersion.current;
    };
  }, [session]);

  const isActive = useCallback(() => session.active && Boolean(getAuthToken()), [session]);

  const loadData = useCallback(async (forceFresh = false): Promise<void> => {
    if (!isActive()) return;
    if (!forceFresh && inFlight.current) return inFlight.current;
    if (!forceFresh && lastSuccess.current !== null && Date.now() - lastSuccess.current < BACKGROUND_THROTTLE_MS) return;

    const version = ++requestVersion.current;
    const isCurrent = () => isActive() && requestVersion.current === version;
    const bumpRefresh = forceFresh || !skipNextFreshBump.current;
    skipNextFreshBump.current = false;
    setIsLoading(true);
    setError(null);
    const request = (async () => {
      try {
        // Do not turn a failed endpoint into a legitimate zero/empty collection.
        const results = await Promise.allSettled([
          apiFetch<DashboardSummaryResponse>('/dashboard/summary'),
          apiFetch<Account[]>('/accounts'),
          apiFetch<Category[]>('/categories'),
          apiFetch<Vault[]>('/vaults'),
        ]);
        if (!isCurrent()) return;
        const [rawSumData, accData, catData, vaultData] = results.map((result) => {
          if (result.status === 'rejected') throw result.reason;
          return result.value;
        }) as [DashboardSummaryResponse, Account[], Category[], Vault[]];
        const sumData = rawSumData ? {
          ...rawSumData,
          total_liquid_cash: Number(rawSumData.total_liquid_cash),
          vault_locked_cash: Number(rawSumData.vault_locked_cash),
          operational_free_cash: Number(rawSumData.operational_free_cash),
          days_remaining: Number(rawSumData.days_remaining),
          daily_safe_runway: Number(rawSumData.daily_safe_runway),
          ...(rawSumData.total_liability_debt !== undefined ? { total_liability_debt: Number(rawSumData.total_liability_debt) } : {}),
          ...(rawSumData.today_spent !== undefined ? { today_spent: Number(rawSumData.today_spent) } : {}),
          ...(rawSumData.safe_runway_threshold !== undefined ? { safe_runway_threshold: Number(rawSumData.safe_runway_threshold) } : {}),
        } : null;
        if (!sumData ||
          ![sumData.total_liquid_cash, sumData.vault_locked_cash, sumData.operational_free_cash,
            sumData.days_remaining, sumData.daily_safe_runway].every(Number.isFinite) ||
          !['HEALTHY', 'WARNING', 'CRITICAL'].includes(sumData.health_status) ||
          !Array.isArray(sumData.upcoming_bills) ||
          !Array.isArray(accData) || !Array.isArray(catData) || !Array.isArray(vaultData)) {
          throw new Error('Data ringkasan keuangan tidak lengkap. Muat ulang halaman lalu coba lagi.');
        }
        setSnapshot({ summary: sumData, accounts: accData, categories: catData, vaults: vaultData });
        const updatedAt = Date.now();
        lastSuccess.current = updatedAt;
        setLastUpdatedAt(updatedAt);
        if (bumpRefresh) setRefreshKey((key) => key + 1);
      } catch (err: unknown) {
        if (isCurrent()) {
          setError(
            normalizeApiError(
              err,
              'Ringkasan keuangan belum dapat dimuat karena gangguan koneksi atau layanan. Periksa jaringan Anda lalu coba lagi.'
            )
          );
        }
      } finally {
        if (isCurrent()) {
          inFlight.current = null;
          setIsLoading(false);
        }
      }
    })();
    inFlight.current = request;
    await request;
  }, [isActive]);

  const refreshAll = useCallback(async (): Promise<void> => {
    await loadData(true);
  }, [loadData]);

  useEffect(() => {
    if (autoFetch) void loadData();
  }, [autoFetch, loadData]);

  useEffect(() => {
    if (!autoFetch || typeof window === 'undefined') return;
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void loadData();
    };
    document.addEventListener('visibilitychange', refreshIfVisible);
    window.addEventListener('focus', refreshIfVisible);
    const intervalId = pollIntervalMs > 0 ? setInterval(refreshIfVisible, pollIntervalMs) : null;
    return () => {
      document.removeEventListener('visibilitychange', refreshIfVisible);
      window.removeEventListener('focus', refreshIfVisible);
      if (intervalId !== null) clearInterval(intervalId);
    };
  }, [autoFetch, pollIntervalMs, loadData]);

  const handleToggleVaultLock = useCallback(async (id: string): Promise<Vault | null> => {
    if (!isActive()) return null;
    const version = ++mutationVersion.current;
    try {
      setVaultError(null);
      const updated = await toggleVaultLock(id);
      if (isActive()) await refreshAll();
      return updated;
    } catch (err: unknown) {
      if (isActive() && mutationVersion.current === version) {
        setVaultError(
          normalizeApiError(
            err,
            'Status kunci pos dana gagal diubah karena gangguan koneksi atau layanan. Periksa jaringan Anda lalu coba lagi.'
          )
        );
      }
      return null;
    }
  }, [isActive, refreshAll]);

  const handleDeleteVault = useCallback(async (id: string): Promise<boolean> => {
    if (!isActive()) return false;
    const version = ++mutationVersion.current;
    try {
      setVaultError(null);
      await deleteVault(id);
      if (isActive()) await refreshAll();
      return true;
    } catch (err: unknown) {
      if (isActive() && mutationVersion.current === version) {
        setVaultError(
          normalizeApiError(
            err,
            'Pos dana gagal dihapus karena gangguan koneksi atau layanan. Pastikan pos tidak terkunci lalu coba lagi.'
          )
        );
      }
      return false;
    }
  }, [isActive, refreshAll]);

  return {
    ...snapshot,
    hasLoaded: snapshot.summary !== null,
    isLoading,
    error,
    vaultError,
    vaultErrorMessage: vaultError,
    setVaultError,
    clearVaultError: () => setVaultError(null),
    loadData,
    refreshAll,
    refreshKey,
    refreshTrigger: refreshKey,
    lastUpdatedAt,
    handleToggleVaultLock,
    handleDeleteVault,
  };
}
