import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Transaction, TransactionFilterParams } from '../types/api';
import { getTransactions, getAuthToken, apiFetch } from '../services/apiClient';
import { useAuth } from '../context/AuthContext';
import { normalizeApiError } from '../utils/errorMessages';

export interface UseTransactionsLedgerOptions {
  initialFilters?: TransactionFilterParams;
  autoFetch?: boolean;
}

/**
 * Encapsulates session-local ledger data, pagination, filtering, and deletion.
 * ponytail: Client-side debounce is managed by TransactionsTable; upgrade hook to manage URL query sync if ledger URLs need shareable filter links.
 */
export function useTransactionsLedger(options: UseTransactionsLedgerOptions = {}) {
  const { initialFilters = { page: 1, page_size: 20 }, autoFetch = true } = options;
  const { user, token, isAuthenticated } = useAuth();
  const session = useMemo(() => ({ active: false }), [user, token, isAuthenticated]);
  const initialFiltersRef = useRef(initialFilters);
  const [snapshot, setSnapshot] = useState({
    transactions: [] as Transaction[],
    pagination: { total: 0, page: initialFilters.page ?? 1, total_pages: 1 },
  });
  const [isLoading, setIsLoading] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<TransactionFilterParams>(initialFilters);
  const filtersRef = useRef(filters);
  const requestVersion = useRef(0);
  const deletionVersion = useRef(0);

  useLayoutEffect(() => {
    session.active = Boolean(user && token && isAuthenticated && getAuthToken());
    ++requestVersion.current;
    ++deletionVersion.current;
    filtersRef.current = initialFiltersRef.current;
    setFilters(initialFiltersRef.current);
    setSnapshot({
      transactions: [],
      pagination: { total: 0, page: initialFiltersRef.current.page ?? 1, total_pages: 1 },
    });
    setIsLoading(false);
    setIsDeleting(false);
    setError(null);
    return () => {
      session.active = false;
      ++requestVersion.current;
      ++deletionVersion.current;
    };
  }, [session]);

  const isActive = useCallback(() => session.active && Boolean(getAuthToken()), [session]);

  const loadTransactions = useCallback(async (customFilters?: TransactionFilterParams): Promise<void> => {
    if (!isActive()) return;
    const version = ++requestVersion.current;
    const isCurrent = () => isActive() && requestVersion.current === version;
    try {
      setIsLoading(true);
      setError(null);
      const res = await getTransactions(customFilters ?? filtersRef.current);
      if (!isCurrent()) return;
      if (Array.isArray(res)) {
        setSnapshot({ transactions: res, pagination: { total: res.length, page: 1, total_pages: 1 } });
      } else if (res && Array.isArray(res.items) &&
        Number.isInteger(res.total) && res.total >= 0 &&
        Number.isInteger(res.page) && res.page >= 1 &&
        Number.isInteger(res.total_pages) && res.total_pages >= 0) {
        setSnapshot({
          transactions: res.items,
          pagination: { total: res.total, page: res.page, total_pages: res.total_pages },
        });
      } else {
        throw new Error('Data riwayat transaksi belum valid. Muat ulang halaman lalu coba lagi.');
      }
    } catch (err: unknown) {
      if (isCurrent()) {
        setError(
          normalizeApiError(
            err,
            'Riwayat transaksi belum dapat dimuat karena gangguan koneksi atau layanan. Periksa jaringan Anda lalu coba lagi.'
          )
        );
      }
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  }, [isActive]);

  const handleParamsChange = useCallback((newParams: TransactionFilterParams) => {
    if (!isActive()) return;
    filtersRef.current = newParams;
    setFilters(newParams);
    void loadTransactions(newParams);
  }, [isActive, loadTransactions]);

  const handlePageChange = useCallback((newPage: number) => {
    handleParamsChange({ ...filtersRef.current, page: newPage });
  }, [handleParamsChange]);

  const deleteTransaction = useCallback(async (id: string): Promise<boolean> => {
    if (!isActive()) return false;
    const version = ++deletionVersion.current;
    const isCurrent = () => isActive() && deletionVersion.current === version;
    try {
      setIsDeleting(true);
      setError(null);
      await apiFetch(`/transactions/${id}`, { method: 'DELETE' });
      if (!isActive()) return false;
      await loadTransactions();
      return isActive();
    } catch (err: unknown) {
      if (isCurrent()) {
        setError(
          normalizeApiError(
            err,
            'Transaksi gagal dihapus karena gangguan koneksi atau layanan. Periksa jaringan Anda lalu coba lagi.'
          )
        );
      }
      return false;
    } finally {
      if (isCurrent()) setIsDeleting(false);
    }
  }, [isActive, loadTransactions]);

  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    if (autoFetch) void loadTransactions();
  }, [autoFetch, loadTransactions]);

  return {
    ...snapshot,
    isLoading,
    isDeleting,
    error,
    setError,
    clearError,
    filters,
    loadTransactions,
    handleParamsChange,
    handlePageChange,
    deleteTransaction,
  };
}
