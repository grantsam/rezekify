import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getAuthHeader,
  setAuthToken,
  clearAuthToken,
  getAuthToken,
  apiFetch,
  updateAccount,
  deactivateAccount,
  getTransactions,
  downloadTransactionsCSV,
  updateTransaction,
  getVaults,
  toggleVaultLock,
  updateVault,
  deleteVault,
  depositVault,
  payBillVault,
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  getSettings,
  validateAIKey,
  updateAISettings,
  switchActiveAIModel,
  unlinkTelegram,
  getTelegramPairingCode,
  updateUserProfile,
  submitVoice,
  refreshAuthToken,
  executeTokenRefresh,
  getChatMessages,
  clearChatMessages,
  submitChatMessage,
  submitChatReceipt,
  submitChatVoice,
  distributeToVaults,
  getAuthProviders,
  getGoogleOAuthStartUrl,
  apiClient,
} from '../services/apiClient';
import {
  getAdminOverview,
  listSharedProviders,
  createSharedProvider,
  updateSharedProvider,
  deleteSharedProvider,
  addSharedKey,
  updateSharedKey,
  deleteSharedKey,
  addSharedModel,
  updateSharedModel,
  deleteSharedModel,
  testSharedProvider,
  getPlatformConfig,
  updatePlatformConfig,
  listAdminUsers,
  updateAdminUserQuota,
  discoverProviderModels,
  batchAddSharedModels,
} from '../services/adminApi';
import {
  Account,
  AccountUpdateRequest,
  Transaction,
  TransactionUpdateRequest,
  Vault,
  VaultUpdateRequest,
  VaultDepositRequest,
  VaultPayBillRequest,
  VaultPayBillResponse,
  VaultDistributeRequest,
  Category,
  CategoryCreateRequest,
  CategoryUpdateRequest,
  ChatMessageItem,
  EnrichedChatResponse,
  CashflowSummaryResponse,
} from '../types/api';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const response = (data: unknown, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => data,
}) as Response;

describe('apiClient authentication headers and utilities', () => {
  beforeEach(() => {
    clearAuthToken();
    vi.restoreAllMocks();
  });

  it.each(['different-token', 'same-token'])('isolates pending refresh storage and promise ownership after relogin (%s)', async (nextToken) => {
    setAuthToken('same-token');
    const oldResponse = deferred<Response>();
    const currentResponse = deferred<Response>();
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockReturnValueOnce(oldResponse.promise).mockReturnValueOnce(currentResponse.promise);
    const oldRefresh = refreshAuthToken();
    clearAuthToken();
    setAuthToken(nextToken);
    const currentRefresh = refreshAuthToken();
    try {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      oldResponse.resolve(response({ access_token: 'obsolete-rotated-token' }));
      expect(await oldRefresh).toBeNull();
      expect(getAuthToken()).toBe(nextToken);
      const joinedRefresh = refreshAuthToken();
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      currentResponse.resolve(response({ access_token: 'current-rotated-token' }));
      expect(await currentRefresh).toBe('current-rotated-token');
      expect(await joinedRefresh).toBe('current-rotated-token');
      expect(getAuthToken()).toBe('current-rotated-token');
    } finally {
      oldResponse.resolve(response({ access_token: 'obsolete-rotated-token' }));
      currentResponse.resolve(response({ access_token: 'current-rotated-token' }));
      await Promise.allSettled([oldRefresh, currentRefresh]);
    }
  });

  it.each(['/auth/logout', '/accounts'])('old %s 401 cannot clear, redirect or refresh the new session', async (endpoint) => {
    setAuthToken('same-token');
    const pending = deferred<Response>();
    const originalLocation = window.location;
    delete (window as any).location;
    window.location = { pathname: '/dashboard', href: 'http://localhost/dashboard' } as any;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(pending.promise)
      .mockResolvedValue(response({ detail: 'Old session expired' }, 401));
    const oldRequest = apiFetch(endpoint).catch((error: Error) => error);
    clearAuthToken();
    setAuthToken('same-token');
    try {
      pending.resolve(response({ detail: 'Old session expired' }, 401));
      expect(await oldRequest).toBeInstanceOf(Error);
      expect(getAuthToken()).toBe('same-token');
      expect(window.location.href).toBe('http://localhost/dashboard');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      (window as any).location = originalLocation;
    }
  });

  it.each(['different-token', 'same-token'])('never retries an old request with a new session credential (%s)', async (nextToken) => {
    setAuthToken('same-token');
    const refreshStarted = deferred<void>();
    const pendingRefresh = deferred<Response>();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/auth/refresh')) {
        refreshStarted.resolve();
        return pendingRefresh.promise;
      }
      return response({ detail: 'Expired' }, 401);
    });
    const oldRequest = apiFetch('/accounts').catch((error: Error) => error);
    await refreshStarted.promise;
    clearAuthToken();
    setAuthToken(nextToken);
    pendingRefresh.resolve(response({ access_token: 'obsolete-token' }));
    expect(await oldRequest).toBeInstanceOf(Error);
    expect(getAuthToken()).toBe(nextToken);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/accounts'))).toHaveLength(1);
  });

  it('rejects an old successful response whose JSON finishes after a same-token relogin', async () => {
    setAuthToken('same-token');
    const jsonStarted = deferred<void>();
    const json = deferred<unknown>();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true, status: 200,
      json: () => { jsonStarted.resolve(); return json.promise; },
    } as Response);
    const oldRequest = apiFetch('/accounts').catch((error: Error) => error);
    await jsonStarted.promise;
    clearAuthToken();
    setAuthToken('same-token');
    json.resolve([{ id: 'old-private-account' }]);
    expect(await oldRequest).toBeInstanceOf(Error);
    expect(getAuthToken()).toBe('same-token');
  });

  it('does not refresh an old CSV request under the new session', async () => {
    setAuthToken('same-token');
    const pending = deferred<Response>();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(pending.promise)
      .mockResolvedValue(response({ detail: 'Expired' }, 401));
    const download = downloadTransactionsCSV().catch((error: Error) => error);
    clearAuthToken();
    setAuthToken('same-token');
    pending.resolve(response({ detail: 'Expired' }, 401));
    expect(await download).toBeInstanceOf(Error);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(getAuthToken()).toBe('same-token');
  });

  it('injects Bearer token when token is set', () => {
    setAuthToken('sample-jwt-token');
    expect(getAuthToken()).toBe('sample-jwt-token');
    const header = getAuthHeader();
    expect(header).toEqual({ Authorization: 'Bearer sample-jwt-token' });
  });

  it('returns empty headers when unauthenticated', () => {
    const header = getAuthHeader();
    expect(header).toEqual({});
  });

  it('clears token cleanly', () => {
    setAuthToken('token-to-clear');
    clearAuthToken();
    expect(getAuthToken()).toBeNull();
    expect(getAuthHeader()).toEqual({});
  });

  it('apiFetch makes authenticated requests with JSON headers', async () => {
    setAuthToken('auth-token-123');
    const mockResponse = { success: true };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const data = await apiFetch('/test-endpoint');
    expect(data).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/test-endpoint',
      expect.objectContaining({
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          Authorization: 'Bearer auth-token-123',
        }),
      })
    );
  });

  it('apiFetch attaches an AbortSignal and cleans up timeout on success', async () => {
    const clearTimeoutSpy = vi.spyOn(global, 'clearTimeout');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });

    await apiFetch('/timeout-check');
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/timeout-check',
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      })
    );
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });

  it('apiFetch cleans up timeout on failure in finally block', async () => {
    const clearTimeoutSpy = vi.spyOn(global, 'clearTimeout');
    global.fetch = vi.fn().mockRejectedValue(new Error('Network failure'));

    await expect(apiFetch('/fail-check')).rejects.toThrow('Network failure');
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });

  it('apiFetch aborts controller signal when 90s timeout expires', async () => {
    vi.useFakeTimers();
    try {
      let fetchSignal: AbortSignal | undefined;
      global.fetch = vi.fn().mockImplementation((_url, init) => {
        fetchSignal = init?.signal;
        return new Promise((_resolve, reject) => {
          fetchSignal?.addEventListener('abort', () => {
            reject(new DOMException('Timeout aborted', 'AbortError'));
          });
        });
      });

      const fetchPromise = apiFetch('/slow-endpoint');
      expect(fetchSignal?.aborted).toBe(false);

      vi.advanceTimersByTime(90_000);
      expect(fetchSignal?.aborted).toBe(true);

      await expect(fetchPromise).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('apiFetch links caller abort signal', async () => {
    const callerController = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    global.fetch = vi.fn().mockImplementation((_url, init) => {
      receivedSignal = init?.signal;
      return new Promise((_resolve, reject) => {
        if (receivedSignal) {
          receivedSignal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }
      });
    });

    const fetchPromise = apiFetch('/caller-signal-check', { signal: callerController.signal });
    expect(receivedSignal?.aborted).toBe(false);
    callerController.abort();
    expect(receivedSignal?.aborted).toBe(true);
    await expect(fetchPromise).rejects.toThrow();
  });

  it('apiFetch immediately aborts if caller signal is already aborted', async () => {
    const callerController = new AbortController();
    callerController.abort();

    let receivedSignal: AbortSignal | undefined;
    global.fetch = vi.fn().mockImplementation((_url, init) => {
      receivedSignal = init?.signal;
      if (receivedSignal?.aborted) {
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    await expect(
      apiFetch('/pre-aborted-check', { signal: callerController.signal })
    ).rejects.toThrow();
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('apiFetch handles 401: clears token and redirects to / if not on /', async () => {
    setAuthToken('expired-token');
    const originalLocation = window.location;
    delete (window as any).location;
    window.location = {
      ...originalLocation,
      pathname: '/dashboard',
      href: 'http://localhost/dashboard',
    } as any;

    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ detail: 'Unauthorized' }),
    });

    await expect(apiFetch('/protected')).rejects.toThrow(
      'Sesi Anda telah berakhir. Silakan masuk kembali.'
    );
    expect(getAuthToken()).toBeNull();
    expect(window.location.href).toBe('/login?reason=session_expired');

    (window as any).location = originalLocation;
  });

  it('apiFetch handles 401: clears token but does not redirect for auth endpoints', async () => {
    setAuthToken('expired-token');
    const originalLocation = window.location;
    delete (window as any).location;
    window.location = {
      ...originalLocation,
      pathname: '/dashboard',
      href: 'http://localhost/dashboard',
    } as any;

    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ detail: 'Invalid credentials' }),
    });

    await expect(apiFetch('/auth/login')).rejects.toThrow('Invalid credentials');
    expect(getAuthToken()).toBeNull();
    expect(window.location.href).toBe('http://localhost/dashboard');

    (window as any).location = originalLocation;
  });

  it('apiFetch handles 401: clears token but does not redirect if already on /', async () => {
    setAuthToken('expired-token');
    const originalLocation = window.location;
    delete (window as any).location;
    window.location = {
      ...originalLocation,
      pathname: '/',
      href: 'http://localhost/',
    } as any;

    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ detail: 'Unauthorized' }),
    });

    await expect(apiFetch('/protected')).rejects.toThrow(
      'Sesi Anda telah berakhir. Silakan masuk kembali.'
    );
    expect(getAuthToken()).toBeNull();
    expect(window.location.href).toBe('http://localhost/');

    (window as any).location = originalLocation;
  });

  it('apiFetch performs silent token refresh on 401 and retries original request', async () => {
    setAuthToken('old-expired-token');

    let callCount = 0;
    global.fetch = vi.fn().mockImplementation((url) => {
      callCount++;
      if (url.includes('/api/v1/auth/refresh')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ access_token: 'new-rotated-token' }),
        });
      }
      if (callCount === 1) {
        // First attempt fails with 401
        return Promise.resolve({
          ok: false,
          status: 401,
          json: async () => ({ detail: 'Token expired' }),
        });
      }
      // Retried request succeeds
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true }),
      });
    });

    const result = await apiFetch<{ success: boolean }>('/accounts');
    expect(result.success).toBe(true);
    expect(getAuthToken()).toBe('new-rotated-token');
  });

  it('apiFetch performs silent token refresh on 401 for /auth/me and retries original request', async () => {
    setAuthToken('old-expired-token');

    let callCount = 0;
    global.fetch = vi.fn().mockImplementation((url) => {
      callCount++;
      if (url.includes('/api/v1/auth/refresh')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ access_token: 'new-auth-me-token' }),
        });
      }
      if (callCount === 1) {
        return Promise.resolve({
          ok: false,
          status: 401,
          json: async () => ({ detail: 'Token expired' }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ id: 'user-1', email: 'test@example.com' }),
      });
    });

    const user = await apiFetch<{ id: string; email: string }>('/auth/me');
    expect(user.id).toBe('user-1');
    expect(getAuthToken()).toBe('new-auth-me-token');
  });

  it('apiFetch coalesces concurrent 401 requests into a single refresh request', async () => {
    setAuthToken('old-expired-token');
    let refreshCalls = 0;

    global.fetch = vi.fn().mockImplementation((url, init) => {
      if (url.includes('/api/v1/auth/refresh')) {
        refreshCalls++;
        return Promise.resolve({
          ok: true,
          json: async () => ({ access_token: 'coalesced-token' }),
        });
      }
      if (url.includes('/accounts') || url.includes('/vaults')) {
        const authHeader = (init as any)?.headers?.Authorization || (global.fetch as any).mock.calls.find((c: any) => c[0] === url)?.[1]?.headers?.Authorization;
        if (authHeader === 'Bearer coalesced-token') {
          return Promise.resolve({ ok: true, json: async () => ({ data: 'ok' }) });
        }
        return Promise.resolve({ ok: false, status: 401, json: async () => ({ detail: 'Unauthorized' }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    const [res1, res2] = await Promise.all([
      apiFetch('/accounts'),
      apiFetch('/vaults'),
    ]);

    expect(res1).toBeDefined();
    expect(res2).toBeDefined();
    expect(refreshCalls).toBe(1);
    expect(getAuthToken()).toBe('coalesced-token');
  });

  it('refreshAuthToken returns token and updates localStorage on success', async () => {
    const clearTimeoutSpy = vi.spyOn(global, 'clearTimeout');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'direct-refresh-token' }),
    });

    const token = await refreshAuthToken();
    expect(token).toBe('direct-refresh-token');
    expect(getAuthToken()).toBe('direct-refresh-token');
    expect(executeTokenRefresh).toBe(refreshAuthToken);
    expect(clearTimeoutSpy).toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/auth/refresh',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        signal: expect.any(AbortSignal),
      })
    );
  });

  it('refreshAuthToken attaches 15s timeout signal and returns null when timeout aborts', async () => {
    vi.useFakeTimers();
    try {
      let refreshSignal: AbortSignal | undefined;
      global.fetch = vi.fn().mockImplementation((_url, init) => {
        refreshSignal = init?.signal;
        return new Promise((_resolve, reject) => {
          refreshSignal?.addEventListener('abort', () => {
            reject(new DOMException('Timeout aborted', 'AbortError'));
          });
        });
      });

      const refreshPromise = refreshAuthToken();
      expect(refreshSignal?.aborted).toBe(false);

      vi.advanceTimersByTime(15_000);
      expect(refreshSignal?.aborted).toBe(true);

      const result = await refreshPromise;
      expect(result).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshAuthToken returns null when refresh fails or throws', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ detail: 'Refresh expired' }),
    });

    const token = await refreshAuthToken();
    expect(token).toBeNull();

    global.fetch = vi.fn().mockRejectedValue(new Error('Network offline'));
    const tokenAfterError = await refreshAuthToken();
    expect(tokenAfterError).toBeNull();
  });

  it('apiFetch throws and does not loop when retried request also fails', async () => {
    setAuthToken('initial-token');
    let attemptCount = 0;

    global.fetch = vi.fn().mockImplementation((url) => {
      if (url.includes('/api/v1/auth/refresh')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ access_token: 'retry-token' }),
        });
      }
      attemptCount++;
      return Promise.resolve({
        ok: false,
        status: 401,
        json: async () => ({ detail: `Attempt ${attemptCount} failed` }),
      });
    });

    await expect(apiFetch('/fail-twice')).rejects.toThrow('Attempt 2 failed');
    expect(attemptCount).toBe(2);
  });

  it('apiFetch throws error with detail message on failed request', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ detail: 'Invalid credentials' }),
    });

    await expect(apiFetch('/protected-endpoint')).rejects.toThrow('Invalid credentials');
  });

  it('apiFetch parses FastAPI 422 validation error array in detail', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({
        detail: [
          { loc: ['body', 'email'], msg: 'value is not a valid email address', type: 'value_error' },
          { loc: ['body', 'password'], msg: 'String should have at least 8 characters', type: 'string_too_short' },
        ],
      }),
    });

    await expect(apiFetch('/auth/register')).rejects.toThrow(
      'Format alamat email tidak valid. Kata sandi minimal 8 karakter.'
    );
  });

  it('apiFetch throws normalized Indonesian error message when response has no detail', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error('Parsing failed');
      },
    });

    await expect(apiFetch('/broken-endpoint')).rejects.toThrow(
      'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
    );
  });

  it('apiFetch normalizes network TypeError and preserves AbortError name on timeout/abort', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(apiFetch('/offline-endpoint')).rejects.toThrow(
      'Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.'
    );

    const abortErr = new DOMException('Aborted', 'AbortError');
    global.fetch = vi.fn().mockRejectedValue(abortErr);
    await expect(apiFetch('/aborted-endpoint')).rejects.toMatchObject({
      name: 'AbortError',
      message: 'Permintaan terlalu lama diproses. Periksa koneksi Anda lalu coba lagi.',
    });
  });

  it('apiFetch omits Content-Type header when body is FormData', async () => {
    setAuthToken('form-token');
    const formData = new FormData();
    formData.append('key', 'value');

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });

    await apiFetch('/upload', { method: 'POST', body: formData });
    const callArgs = (global.fetch as any).mock.calls[0];
    const headers = callArgs[1].headers;
    expect(headers['Content-Type']).toBeUndefined();
    expect(headers['Authorization']).toBe('Bearer form-token');
  });

  it('apiFetch normalizes endpoints missing leading slash', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });

    await apiFetch('no-leading-slash');
    expect(global.fetch).toHaveBeenCalledWith('http://localhost:8000/api/v1/no-leading-slash', expect.anything());
  });

  it('getTransactions sends GET /transactions with serialized query parameters', async () => {
    setAuthToken('auth-token-123');
    const mockResponse = {
      items: [
        {
          id: 'tx-1',
          description: 'Belanja Buku',
          source_channel: 'WEB_MANUAL',
          transaction_date: '2026-09-21T10:00:00Z',
        },
      ],
      total: 1,
      page: 1,
      page_size: 10,
      total_pages: 1,
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await getTransactions({
      account_id: 'acc-123',
      category_id: 'cat-456',
      search: 'Buku',
      start_date: '2026-09-01T00:00:00Z',
      end_date: '2026-09-30T23:59:59Z',
      page: 1,
      page_size: 10,
    });

    expect(res).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/transactions?account_id=acc-123&category_id=cat-456&search=Buku&start_date=2026-09-01T00%3A00%3A00Z&end_date=2026-09-30T23%3A59%3A59Z&page=1&page_size=10',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer auth-token-123',
        }),
      })
    );
  });

  it('getTransactions handles empty/optional params', async () => {
    setAuthToken('auth-token-123');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ items: [], total: 0, page: 1, page_size: 20, total_pages: 1 }),
    });

    await getTransactions();
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/transactions',
      expect.anything()
    );
  });

  it('downloadTransactionsCSV requests export with filters and triggers file download', async () => {
    setAuthToken('auth-token-123');
    const mockBlob = new Blob(['sample,csv,data'], { type: 'text/csv' });
    const mockHeaders = new Headers();
    mockHeaders.set('Content-Disposition', 'attachment; filename="rezekify_transaksi_20261013.csv"');

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: mockHeaders,
      blob: async () => mockBlob,
    });

    const realAnchor = document.createElement('a');
    const clickSpy = vi.spyOn(realAnchor, 'click').mockImplementation(() => {});
    const createElementSpy = vi.spyOn(document, 'createElement').mockReturnValue(realAnchor);

    await downloadTransactionsCSV({
      account_id: 'acc-123',
      category_id: 'cat-456',
      start_date: '2026-09-01T00:00:00Z',
      end_date: '2026-09-30T23:59:59Z',
    });

    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/transactions/export?account_id=acc-123&category_id=cat-456&start_date=2026-09-01T00%3A00%3A00Z&end_date=2026-09-30T23%3A59%3A59Z',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer auth-token-123',
        }),
      })
    );
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(realAnchor.download).toBe('rezekify_transaksi_20261013.csv');
    createElementSpy.mockRestore();
  });

  it('downloadTransactionsCSV throws an error when request fails', async () => {
    setAuthToken('auth-token-123');
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
    });

    await expect(downloadTransactionsCSV()).rejects.toThrow(
      'Layanan sedang mengalami gangguan sementara. Coba beberapa saat lagi.'
    );
  });

  it('downloadTransactionsCSV normalizes TypeError network failures without leaking raw text', async () => {
    setAuthToken('auth-token-123');
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    const promise = downloadTransactionsCSV();
    await expect(promise).rejects.toThrow(
      'Koneksi internet terputus. Periksa jaringan Anda lalu coba lagi.'
    );
    await expect(promise).rejects.not.toThrow(/Failed to fetch/);
  });

  it('downloadTransactionsCSV passes backend detail on error and redirects on failed 401 refresh', async () => {
    setAuthToken('auth-token-123');
    const originalLocation = window.location;
    delete (window as any).location;
    window.location = {
      ...originalLocation,
      pathname: '/dashboard',
      href: 'http://localhost/dashboard',
    } as any;

    try {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ detail: 'Sesi ekspor berakhir.' }),
      });

      await expect(downloadTransactionsCSV()).rejects.toThrow('Sesi ekspor berakhir.');
      expect(getAuthToken()).toBeNull();
      expect(window.location.href).toBe('/login?reason=session_expired');
    } finally {
      (window as any).location = originalLocation;
    }
  });

  it('updateTransaction sends PUT request with correct URL, auth headers, and body', async () => {
    setAuthToken('auth-token-123');
    const mockTx: Transaction = {
      id: 'tx-123',
      description: 'Updated lunch',
      source_channel: 'WEB_MANUAL',
      transaction_date: '2026-09-22T12:00:00Z',
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockTx,
    });

    const payload: TransactionUpdateRequest = {
      amount: 75000,
      description: 'Updated lunch',
      account_id: 'acc-1',
      category_id: 'cat-1',
      transaction_date: '2026-09-22T12:00:00Z',
    };

    const res = await updateTransaction('tx-123', payload);
    expect(res).toEqual(mockTx);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/transactions/tx-123',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(payload),
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          Authorization: 'Bearer auth-token-123',
        }),
      })
    );
  });

  it('getVaults calls GET /vaults and returns vaults list', async () => {
    setAuthToken('auth-token-123');
    const mockVaults: Vault[] = [
      {
        id: 'vault-1',
        name: 'Dana Darurat',
        vault_type: 'SAVINGS',
        target_amount: 10000000,
        allocated_amount: 5000000,
        target_date: '2026-12-31',
        is_locked: false,
      },
    ];

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockVaults,
    });

    const res = await getVaults();
    expect(res).toEqual(mockVaults);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/vaults',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer auth-token-123',
        }),
      })
    );
  });

  it('toggleVaultLock sends PATCH /vaults/:id/toggle-lock', async () => {
    setAuthToken('auth-token-123');
    const mockVault: Vault = {
      id: 'vault-1',
      name: 'Dana Darurat',
      vault_type: 'SAVINGS',
      target_amount: 10000000,
      allocated_amount: 5000000,
      is_locked: true,
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockVault,
    });

    const res = await toggleVaultLock('vault-1');
    expect(res).toEqual(mockVault);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/vaults/vault-1/toggle-lock',
      expect.objectContaining({
        method: 'PATCH',
        headers: expect.objectContaining({
          Authorization: 'Bearer auth-token-123',
        }),
      })
    );
  });

  it('updateVault sends PUT /vaults/:id with payload', async () => {
    setAuthToken('auth-token-123');
    const mockVault: Vault = {
      id: 'vault-1',
      name: 'Dana Darurat Update',
      vault_type: 'SAVINGS',
      target_amount: 15000000,
      allocated_amount: 6000000,
      is_locked: false,
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockVault,
    });

    const payload: VaultUpdateRequest = {
      name: 'Dana Darurat Update',
      target_amount: 15000000,
      allocated_amount: 6000000,
    };

    const res = await updateVault('vault-1', payload);
    expect(res).toEqual(mockVault);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/vaults/vault-1',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(payload),
        headers: expect.objectContaining({
          Authorization: 'Bearer auth-token-123',
          'Content-Type': 'application/json',
        }),
      })
    );
  });

  it('deleteVault sends DELETE /vaults/:id', async () => {
    setAuthToken('auth-token-123');
    const mockResult = { detail: 'Vault deleted successfully' };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResult,
    });

    const res = await deleteVault('vault-1');
    expect(res).toEqual(mockResult);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/vaults/vault-1',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer auth-token-123',
        }),
      })
    );
  });

  it('depositVault sends POST /vaults/:id/deposit with body', async () => {
    setAuthToken('sample-token');
    const mockVault: Vault = {
      id: 'v-123',
      name: 'Dana Darurat',
      vault_type: 'SAVINGS',
      target_amount: 5000000,
      allocated_amount: 1500000,
      is_locked: true,
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockVault,
    });

    const payload: VaultDepositRequest = { amount: 500000, source_account_id: 'acc-1' };
    const res = await depositVault('v-123', payload);
    expect(res).toEqual(mockVault);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/vaults/v-123/deposit',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(payload),
      })
    );
  });

  it('payBillVault sends POST /vaults/:id/pay-bill with body', async () => {
    setAuthToken('sample-token');
    const mockResponse: VaultPayBillResponse = {
      vault: {
        id: 'v-456',
        name: 'Listrik PLN',
        vault_type: 'FIXED_BILL',
        target_amount: 500000,
        allocated_amount: 0,
        target_date: '2026-11-20',
        is_locked: true,
      },
      transaction: {
        id: 'tx-999',
        description: 'Pembayaran tagihan: Listrik PLN',
        source_channel: 'WEB_UI',
        transaction_date: '2026-10-20T10:00:00Z',
      },
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const payload: VaultPayBillRequest = { account_id: 'acc-1', amount: 500000 };
    const res = await payBillVault('v-456', payload);
    expect(res).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/vaults/v-456/pay-bill',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(payload),
      })
    );
  });
});

describe('Settings and BYOK API Client functions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('getSettings calls GET /settings', async () => {
    const mockSettings = {
      telegram: { is_connected: true, telegram_chat_id: 12345, bot_username: 'RezekifyBot' },
      ai: {
        is_custom_ai_enabled: false,
        provider: 'SYSTEM',
        protocol: null,
        base_url: null,
        model: 'gemini-2.5-flash',
        has_api_key: false,
      },
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockSettings,
    });

    const res = await getSettings();
    expect(res).toEqual(mockSettings);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/settings',
      expect.objectContaining({ method: undefined })
    );
  });

  it('validateAIKey calls POST /settings/ai/validate', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ valid: true, message: 'Valid' }),
    });

    const res = await validateAIKey({
      protocol: 'OPENAI',
      base_url: 'https://api.openai.com/v1',
      api_key: 'test-key-12345',
      model: 'gpt-4o-mini',
    });
    expect(res.valid).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/settings/ai/validate',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          protocol: 'OPENAI',
          base_url: 'https://api.openai.com/v1',
          api_key: 'test-key-12345',
          model: 'gpt-4o-mini',
        }),
      })
    );
  });

  it('updateAISettings calls PUT /settings/ai', async () => {
    const mockUpdated = {
      is_custom_ai_enabled: true,
      provider: 'CUSTOM',
      protocol: 'OPENAI',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      has_api_key: true,
      key_hint: '...mini',
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockUpdated,
    });

    const res = await updateAISettings({
      is_custom_ai_enabled: true,
      provider: 'CUSTOM',
      protocol: 'OPENAI',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      api_key: 'custom-key-99',
    });
    expect(res).toEqual(mockUpdated);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/settings/ai',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          is_custom_ai_enabled: true,
          provider: 'CUSTOM',
          protocol: 'OPENAI',
          base_url: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
          api_key: 'custom-key-99',
        }),
      })
    );
  });

  it('switchActiveAIModel sends PUT /settings/ai/active-model and returns updated AISettingsResponse', async () => {
    setAuthToken('settings-token');
    const mockUpdated = {
      is_custom_ai_enabled: true,
      provider: 'CUSTOM' as const,
      protocol: 'ANTHROPIC' as const,
      base_url: 'https://api.anthropic.com',
      model: 'claude-3-5-sonnet-latest',
      has_api_key: true,
      key_hint: '...2222',
      active_profile_id: 'prof-anthropic',
      profiles: [],
      available_models: [],
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockUpdated,
    });

    const payload = {
      provider: 'CUSTOM' as const,
      profile_id: 'prof-anthropic',
      model: 'claude-3-5-sonnet-latest',
    };
    const res = await switchActiveAIModel(payload);
    expect(res).toEqual(mockUpdated);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/settings/ai/active-model',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(payload),
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          Authorization: 'Bearer settings-token',
        }),
      })
    );
  });

  it('unlinkTelegram calls POST /settings/telegram/unlink', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, message: 'Unlinked' }),
    });

    const res = await unlinkTelegram();
    expect(res.success).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/settings/telegram/unlink',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('getTelegramPairingCode calls POST /auth/telegram-pairing-code', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ pairing_code: 'DK-4444' }),
    });

    const res = await getTelegramPairingCode();
    expect(res.pairing_code).toBe('DK-4444');
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/auth/telegram-pairing-code',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('updateUserProfile calls PUT /settings/profile', async () => {
    const mockProfile = {
      id: 'user-123',
      email: 'test@rezekify.local',
      full_name: 'Tester',
      monthly_cycle_day: 15,
      safe_runway_threshold: 40000,
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockProfile,
    });

    const res = await updateUserProfile({
      monthly_cycle_day: 15,
      safe_runway_threshold: 40000,
    });
    expect(res).toEqual(mockProfile);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/settings/profile',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          monthly_cycle_day: 15,
          safe_runway_threshold: 40000,
        }),
      })
    );
  });
});

describe('Categories API Client functions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAuthToken('cat-auth-token');
  });

  it('getCategories calls GET /categories', async () => {
    const mockCategories: Category[] = [
      { id: 'cat-1', name: 'Makanan', category_type: 'EXPENSE', icon: 'utensils', color: '#ef4444' },
      { id: 'cat-2', name: 'Gaji', category_type: 'INCOME', icon: 'briefcase', color: '#10b981' },
    ];
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockCategories,
    });

    const res = await getCategories();
    expect(res).toEqual(mockCategories);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/categories',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer cat-auth-token',
        }),
      })
    );
  });

  it('createCategory calls POST /categories with payload', async () => {
    const payload: CategoryCreateRequest = {
      name: 'Transportasi',
      category_type: 'EXPENSE',
      icon: 'car',
      color: '#3b82f6',
    };
    const mockCreated: Category = {
      id: 'cat-3',
      ...payload,
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockCreated,
    });

    const res = await createCategory(payload);
    expect(res).toEqual(mockCreated);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/categories',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(payload),
        headers: expect.objectContaining({
          Authorization: 'Bearer cat-auth-token',
          'Content-Type': 'application/json',
        }),
      })
    );
  });

  it('updateCategory calls PUT /categories/:id with payload', async () => {
    const payload: CategoryUpdateRequest = {
      name: 'Transportasi Umum',
      color: '#06b6d4',
    };
    const mockUpdated: Category = {
      id: 'cat-3',
      name: 'Transportasi Umum',
      category_type: 'EXPENSE',
      icon: 'car',
      color: '#06b6d4',
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockUpdated,
    });

    const res = await updateCategory('cat-3', payload);
    expect(res).toEqual(mockUpdated);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/categories/cat-3',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(payload),
        headers: expect.objectContaining({
          Authorization: 'Bearer cat-auth-token',
          'Content-Type': 'application/json',
        }),
      })
    );
  });

  it('deleteCategory calls DELETE /categories/:id', async () => {
    const mockResponse = { detail: 'Category deleted.' };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await deleteCategory('cat-3');
    expect(res).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/categories/cat-3',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer cat-auth-token',
        }),
      })
    );
  });
});

describe('Accounts API Client functions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAuthToken('acc-auth-token');
  });

  it('updateAccount calls PUT /accounts/:id with payload', async () => {
    const payload: AccountUpdateRequest = {
      name: 'Bank Jago Bisnis',
      account_type: 'BANK',
    };
    const mockUpdated: Account = {
      id: 'acc-1',
      name: 'Bank Jago Bisnis',
      account_type: 'BANK',
      current_balance: 1500000,
      is_active: true,
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockUpdated,
    });

    const res = await updateAccount('acc-1', payload);
    expect(res).toEqual(mockUpdated);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/accounts/acc-1',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(payload),
        headers: expect.objectContaining({
          Authorization: 'Bearer acc-auth-token',
          'Content-Type': 'application/json',
        }),
      })
    );
  });

  it('deactivateAccount calls DELETE /accounts/:id', async () => {
    const mockResponse = { detail: 'Rekening berhasil dinonaktifkan.' };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await deactivateAccount('acc-1');
    expect(res).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/accounts/acc-1',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer acc-auth-token',
        }),
      })
    );
  });
});

describe('submitVoice API Client function', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAuthToken('voice-auth-token');
  });

  it('submits voice note blob via FormData to /dashboard/ai-voice', async () => {
    const mockBlob = new Blob(['voice-data'], { type: 'audio/webm' });
    const mockResponse = {
      reply: 'Tercatat: Rp 25.000 via BCA',
      transcription: 'beli kopi 25rb',
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await submitVoice(mockBlob, 'struk kopi');
    expect(res).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/dashboard/ai-voice',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer voice-auth-token',
        }),
      })
    );

    const callArgs = (global.fetch as any).mock.calls[0];
    const body = callArgs[1].body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('file')).toBeInstanceOf(Blob);
    expect(body.get('message')).toBe('struk kopi');
  });

  it('submits voice note blob without caption', async () => {
    const mockBlob = new Blob(['voice-data'], { type: 'audio/webm' });
    const mockResponse = {
      reply: 'Tercatat!',
      transcription: 'beli bensin 50rb',
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await submitVoice(mockBlob);
    expect(res).toEqual(mockResponse);

    const callArgs = (global.fetch as any).mock.calls[0];
    const body = callArgs[1].body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('file')).toBeInstanceOf(Blob);
    expect(body.get('message')).toBeNull();
  });
});

describe('apiClient chat endpoints', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAuthToken('chat-auth-token');
  });

  it('getChatMessages calls GET /dashboard/ai-chat/messages with query params', async () => {
    const mockMessages: ChatMessageItem[] = [
      {
        id: 'msg-1',
        role: 'user',
        content: 'Beli kopi 25rb',
        created_at: '2026-09-29T10:00:00Z',
      },
      {
        id: 'msg-2',
        role: 'assistant',
        content: 'Tercatat: Rp 25.000 via BCA',
        transaction_id: 'tx-123',
        transaction: {
          id: 'tx-123',
          amount: 25000,
          account_name: 'BCA',
          category_name: 'Kopi',
          description: 'Beli kopi',
          type: 'EXPENSE',
          account_balance_after: 500000,
        },
        metadata: { source: 'chat' },
        created_at: '2026-09-29T10:00:01Z',
      },
    ];

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockMessages,
    });

    const res = await getChatMessages(50, 0);
    expect(res).toEqual(mockMessages);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/dashboard/ai-chat/messages?limit=50&offset=0',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer chat-auth-token',
        }),
      })
    );

    const resBefore = await getChatMessages(50, 0, 'anchor-msg-10');
    expect(resBefore).toEqual(mockMessages);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/dashboard/ai-chat/messages?limit=50&offset=0&before_id=anchor-msg-10',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer chat-auth-token',
        }),
      })
    );
  });

  it('clearChatMessages sends DELETE to /dashboard/ai-chat/messages', async () => {
    const mockResponse = { status: 'cleared' };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await clearChatMessages();
    expect(res).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/dashboard/ai-chat/messages',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer chat-auth-token',
        }),
      })
    );
  });

  it('submitChatMessage sends POST to /dashboard/ai-chat with JSON message body', async () => {
    const mockResponse: EnrichedChatResponse = {
      reply: 'Tercatat: Nasi Padang Rp 20.000',
      message_id: 'msg-asst-1',
      transaction: {
        id: 'tx-2',
        amount: 20000,
        account_name: 'Cash',
        category_name: 'Makanan',
        description: 'Nasi Padang',
        type: 'EXPENSE',
      },
      telemetry: {
        operational_free_cash: 1500000,
        daily_safe_runway: 50000,
        days_remaining: 30,
        health_status: 'HEALTHY',
      },
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await submitChatMessage('Makan siang 20rb');
    expect(res).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/dashboard/ai-chat',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ message: 'Makan siang 20rb' }),
        headers: expect.objectContaining({
          Authorization: 'Bearer chat-auth-token',
          'Content-Type': 'application/json',
        }),
      })
    );
  });

  it('submitChatReceipt sends POST to /dashboard/ai-receipt with FormData file and optional message', async () => {
    // Undecodable image: compression falls back to the original file.
    class BrokenImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    vi.stubGlobal('Image', BrokenImage);
    const mockFile = new File(['fake image data'], 'receipt.jpg', { type: 'image/jpeg' });
    const mockResponse: EnrichedChatResponse = {
      reply: 'Struk berhasil diproses: Rp 150.000',
      message_id: 'msg-receipt-1',
      transaction: {
        id: 'tx-receipt-1',
        amount: 150000,
        account_name: 'BCA',
        category_name: 'Belanja',
        description: 'Superindo',
        type: 'EXPENSE',
      },
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await submitChatReceipt(mockFile, 'Belanja bulanan');
    expect(res).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/dashboard/ai-receipt',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer chat-auth-token',
        }),
      })
    );

    const callArgs = (global.fetch as any).mock.calls[0];
    const body = callArgs[1].body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('file')).toBe(mockFile);
    expect(body.get('message')).toBe('Belanja bulanan');
    vi.unstubAllGlobals();
  });

  it('submitChatReceipt uploads the compressed JPEG for a large receipt image', async () => {
    class LargeImage {
      width = 3200;
      height = 2400;
      naturalWidth = 3200;
      naturalHeight = 2400;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        setTimeout(() => this.onload?.(), 0);
      }
    }
    vi.stubGlobal('Image', LargeImage);
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage,
    } as any);
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback, type) => {
        callback(new Blob([new ArrayBuffer(30000)], { type: type || 'image/jpeg' }));
      });
    const mockFile = new File([new ArrayBuffer(4000000)], 'struk-kamera.png', {
      type: 'image/png',
    });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ reply: 'Struk diproses' }),
    });

    await submitChatReceipt(mockFile, 'catat ini');

    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1600, 1200);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.8);
    const body = (global.fetch as any).mock.calls[0][1].body as FormData;
    const uploaded = body.get('file') as File;
    expect(uploaded).not.toBe(mockFile);
    expect(uploaded.name).toBe('struk-kamera.jpg');
    expect(uploaded.type).toBe('image/jpeg');
    expect(uploaded.size).toBe(30000);
    expect(body.get('message')).toBe('catat ini');
    vi.unstubAllGlobals();
  });

  it('submitChatReceipt works without optional message', async () => {
    class BrokenImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    vi.stubGlobal('Image', BrokenImage);
    const mockFile = new File(['fake image data'], 'receipt.png', { type: 'image/png' });
    const mockResponse: EnrichedChatResponse = {
      reply: 'Struk diproses',
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await submitChatReceipt(mockFile);
    expect(res).toEqual(mockResponse);

    const callArgs = (global.fetch as any).mock.calls[0];
    const body = callArgs[1].body as FormData;
    expect(body.get('file')).toBe(mockFile);
    expect(body.get('message')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('submitChatVoice sends POST to /dashboard/ai-voice with FormData and returns EnrichedChatResponse', async () => {
    const mockBlob = new Blob(['voice-data'], { type: 'audio/webm' });
    const mockResponse: EnrichedChatResponse = {
      reply: 'Voice note diproses',
      transcription: 'Beli bensin 30rb',
      message_id: 'msg-voice-1',
      transaction: {
        id: 'tx-voice-1',
        amount: 30000,
        account_name: 'Cash',
        category_name: 'Bensin',
        description: 'Beli bensin',
        type: 'EXPENSE',
      },
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockResponse,
    });

    const res = await submitChatVoice(mockBlob, 'caption test');
    expect(res).toEqual(mockResponse);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/dashboard/ai-voice',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer chat-auth-token',
        }),
      })
    );

    const callArgs = (global.fetch as any).mock.calls[0];
    const body = callArgs[1].body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('file')).toBeInstanceOf(Blob);
    expect(body.get('message')).toBe('caption test');
  });
});

describe('distributeToVaults API client method', () => {
  it('posts payload to /vaults/distribute and returns response', async () => {
    const mockRequest: VaultDistributeRequest = {
      total_amount: 5000000,
      source_account_id: 'acc-123',
      allocations: [
        { vault_id: 'vault-1', amount: 1500000 },
        { vault_id: 'vault-2', amount: 3500000 },
      ],
    };

    const mockResponse = {
      total_allocated: 5000000,
      source_account_id: 'acc-123',
      vaults: [
        { id: 'vault-1', name: 'Kost', allocated_amount: 1500000, is_locked: true },
        { id: 'vault-2', name: 'Tabungan', allocated_amount: 3500000, is_locked: true },
      ],
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => mockResponse,
      headers: new Headers({ 'content-type': 'application/json' }),
    } as Response);

    const result = await distributeToVaults(mockRequest);
    expect(result).toEqual(mockResponse);
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/vaults/distribute'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(mockRequest),
      })
    );
  });

  it('getCashflowSummary calls /analytics/cashflow-summary and returns CashflowSummaryResponse', async () => {
    const mockCashflow: CashflowSummaryResponse = {
      period: 'cashflow',
      cycle_start_date: '2026-10-01',
      cycle_end_date: '2026-10-23',
      total_income: 10000000,
      total_expense: 4000000,
      net_cashflow: 6000000,
      savings_rate: 60.0,
      status: 'HEALTHY',
    };

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockCashflow,
    });

    const result = await apiClient.getCashflowSummary();

    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/analytics/cashflow-summary'),
      expect.objectContaining({
        headers: expect.any(Object),
      })
    );
    expect(result).toEqual(mockCashflow);
    expect(result.period).toBe('cashflow');
    expect(result.status).toBe('HEALTHY');
  });
});

describe('Google OAuth API client helpers', () => {
  it('getAuthProviders calls /auth/providers with credentials include and returns google_enabled flag', async () => {
    const controller = new AbortController();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ google_enabled: true }),
    } as Response);

    const result = await getAuthProviders(controller.signal);

    expect(result).toEqual({ google_enabled: true });
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://localhost:8000/api/v1/auth/providers',
      {
        method: 'GET',
        credentials: 'include',
        signal: controller.signal,
      }
    );
  });

  it('getAuthProviders returns google_enabled: false on non-OK response, network error, or invalid JSON', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 503,
    } as Response);
    expect(await getAuthProviders()).toEqual({ google_enabled: false });

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await getAuthProviders()).toEqual({ google_enabled: false });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    } as unknown as Response);
    expect(await getAuthProviders()).toEqual({ google_enabled: false });
  });

  it('getGoogleOAuthStartUrl returns backend Google OAuth start endpoint', () => {
    expect(getGoogleOAuthStartUrl()).toBe('http://localhost:8000/api/v1/auth/google/start');
  });
});

describe('adminApi wrappers', () => {
  beforeEach(() => {
    setAuthToken('admin-token');
  });

  it('calls all /admin/* endpoints with expected HTTP methods, paths, and payloads', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    });
    global.fetch = fetchMock;

    await getAdminOverview();
    await listSharedProviders();
    await createSharedProvider({ name: 'Gemini', protocol: 'GEMINI', priority: 10, is_enabled: true });
    await updateSharedProvider('p1', { is_enabled: false });
    await deleteSharedProvider('p1');
    await addSharedKey('p1', { label: 'K1', api_key: 'AIzaTest1234', is_enabled: true });
    await updateSharedKey('k1', { reset_cooldown: true });
    await deleteSharedKey('k1');
    await addSharedModel('p1', { model_name: 'gemini-2.5-flash', display_name: 'Flash' });
    await updateSharedModel('m1', { is_user_selectable: false });
    await deleteSharedModel('m1');
    await testSharedProvider('p1', { key_id: 'k1' });
    await getPlatformConfig();
    await updatePlatformConfig({ is_shared_ai_paused: true });
    await listAdminUsers('budi@rezekify.id');
    await updateAdminUserQuota('u1', { bonus_delta: 10 });
    await discoverProviderModels('p1', 'k1');
    await batchAddSharedModels('p1', [{ model_name: 'gemini-2.5-flash', display_name: 'Gemini 2.5 Flash' }]);

    const calls = fetchMock.mock.calls.map(([url, init]) => ({
      url: String(url),
      method: (init as RequestInit)?.method ?? 'GET',
      body: (init as RequestInit)?.body,
    }));

    expect(calls).toEqual([
      { url: 'http://localhost:8000/api/v1/admin/overview', method: 'GET', body: undefined },
      { url: 'http://localhost:8000/api/v1/admin/providers', method: 'GET', body: undefined },
      { url: 'http://localhost:8000/api/v1/admin/providers', method: 'POST', body: expect.any(String) },
      { url: 'http://localhost:8000/api/v1/admin/providers/p1', method: 'PUT', body: expect.any(String) },
      { url: 'http://localhost:8000/api/v1/admin/providers/p1', method: 'DELETE', body: undefined },
      { url: 'http://localhost:8000/api/v1/admin/providers/p1/keys', method: 'POST', body: expect.any(String) },
      { url: 'http://localhost:8000/api/v1/admin/keys/k1', method: 'PUT', body: expect.any(String) },
      { url: 'http://localhost:8000/api/v1/admin/keys/k1', method: 'DELETE', body: undefined },
      { url: 'http://localhost:8000/api/v1/admin/providers/p1/models', method: 'POST', body: expect.any(String) },
      { url: 'http://localhost:8000/api/v1/admin/models/m1', method: 'PUT', body: expect.any(String) },
      { url: 'http://localhost:8000/api/v1/admin/models/m1', method: 'DELETE', body: undefined },
      { url: 'http://localhost:8000/api/v1/admin/providers/p1/test', method: 'POST', body: expect.any(String) },
      { url: 'http://localhost:8000/api/v1/admin/config', method: 'GET', body: undefined },
      { url: 'http://localhost:8000/api/v1/admin/config', method: 'PUT', body: expect.any(String) },
      { url: 'http://localhost:8000/api/v1/admin/users?search=budi%40rezekify.id', method: 'GET', body: undefined },
      { url: 'http://localhost:8000/api/v1/admin/users/u1/quota', method: 'POST', body: expect.any(String) },
      {
        url: 'http://localhost:8000/api/v1/admin/providers/p1/discover-models',
        method: 'POST',
        body: JSON.stringify({ key_id: 'k1' }),
      },
      {
        url: 'http://localhost:8000/api/v1/admin/providers/p1/models/batch',
        method: 'POST',
        body: JSON.stringify({
          models: [{ model_name: 'gemini-2.5-flash', display_name: 'Gemini 2.5 Flash' }],
        }),
      },
    ]);
  });
});


