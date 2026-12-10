import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '../context/AuthContext';
import * as apiClient from '../services/apiClient';
import { useDashboardData } from '../hooks/useDashboardData';
import { useTransactionsLedger } from '../hooks/useTransactionsLedger';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const profile = { id: 'same-user', email: 'test@example.com', full_name: 'Test User' };
const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>;

describe('AuthContext and useAuth hook', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('logout evicts locally before the network settles', async () => {
    apiClient.setAuthToken('active-token');
    const logoutRequest = deferred<unknown>();
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) =>
      (endpoint === '/auth/logout' ? logoutRequest.promise : profile) as any);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));

    let logout!: Promise<void>;
    act(() => { logout = result.current.logout(); });
    expect(apiClient.getAuthToken()).toBeNull();
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.isLoading).toBe(false);
    await act(async () => { logoutRequest.resolve({}); await logout; });
  });

  it.each(['success', 'failure'] as const)('late auth initialization cannot undo logout (%s)', async (outcome) => {
    apiClient.setAuthToken('old-token');
    const init = deferred<typeof profile>();
    const login = deferred<{ access_token: string }>();
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/me') return init.promise as any;
      if (endpoint === '/auth/login') return login.promise as any;
      return {} as any;
    });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => { await result.current.logout(); });
    let pendingLogin!: Promise<void>;
    act(() => { pendingLogin = result.current.login('test@example.com', 'password'); });
    await act(async () => {
      if (outcome === 'success') init.resolve(profile);
      else init.reject(new Error('Expired initialization'));
    });
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
    expect(result.current.isLoading).toBe(false);
    expect(apiClient.getAuthToken()).toBeNull();
    vi.mocked(apiClient.apiFetch).mockResolvedValue(profile);
    await act(async () => { login.resolve({ access_token: 'new-token' }); await pendingLogin; });
    expect(result.current.user).toEqual(profile);
    expect(result.current.token).toBe('new-token');
  });

  it.each(['login', 'register'] as const)('ignores a delayed %s credential response after logout', async (method) => {
    const request = deferred<{ access_token: string; user: typeof profile }>();
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) =>
      (endpoint === `/auth/${method}` ? request.promise : {}) as any);
    const { result } = renderHook(() => useAuth(), { wrapper });
    let pending!: Promise<void>;
    act(() => {
      pending = method === 'login'
        ? result.current.login('test@example.com', 'password')
        : result.current.register('test@example.com', 'password', 'Test User');
    });
    await act(async () => { await result.current.logout(); });
    await act(async () => { request.resolve({ access_token: 'obsolete', user: profile }); await pending; });
    expect(result.current.user).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.isLoading).toBe(false);
    expect(apiClient.getAuthToken()).toBeNull();
  });

  it('late logout completion cannot evict a same-user relogin', async () => {
    apiClient.setAuthToken('same-token');
    const logoutRequest = deferred<unknown>();
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/logout') return logoutRequest.promise as any;
      if (endpoint === '/auth/login') return { access_token: 'same-token' } as any;
      return { ...profile } as any;
    });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
    let logout!: Promise<void>;
    act(() => { logout = result.current.logout(); });
    await act(async () => { await result.current.login('test@example.com', 'password'); });
    await act(async () => { logoutRequest.resolve({}); await logout; });
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.token).toBe('same-token');
    expect(apiClient.getAuthToken()).toBe('same-token');
  });

  it('unmounted initialization cannot clear a later provider credential', async () => {
    apiClient.setAuthToken('old-token');
    const init = deferred<typeof profile>();
    vi.spyOn(apiClient, 'apiFetch').mockReturnValue(init.promise);
    const { unmount } = renderHook(() => useAuth(), { wrapper });
    unmount();
    apiClient.setAuthToken('new-provider-token');
    await act(async () => { init.reject(new Error('Old provider failure')); });
    expect(apiClient.getAuthToken()).toBe('new-provider-token');
  });

  it.each(['different-user', 'same-user'] as const)('real client keeps new dashboard data after old refresh and logout 401 (%s)', async (identity) => {
    apiClient.setAuthToken('old-token');
    const nextToken = identity === 'same-user' ? 'old-token' : 'new-token';
    const nextProfile = identity === 'same-user' ? profile : { ...profile, id: 'new-user' };
    const refresh = deferred<Response>();
    const logoutResponse = deferred<Response>();
    let signedInAgain = false;
    const summary = {
      total_liquid_cash: 100, vault_locked_cash: 0, operational_free_cash: 100,
      days_remaining: 10, daily_safe_runway: 10, health_status: 'HEALTHY', upcoming_bills: [],
    };
    const response = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => data }) as Response;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const endpoint = String(url);
      if (endpoint.endsWith('/auth/logout')) return logoutResponse.promise;
      if (endpoint.endsWith('/auth/login')) {
        signedInAgain = true;
        return response({ access_token: nextToken });
      }
      if (endpoint.endsWith('/auth/me')) return response(signedInAgain ? nextProfile : profile);
      if (endpoint.endsWith('/auth/refresh')) return refresh.promise;
      if (endpoint.endsWith('/dashboard/summary')) {
        if (!signedInAgain) return response({ detail: 'Expired' }, 401);
        const authorization = (init?.headers as Record<string, string>).Authorization;
        return response({ ...summary, daily_safe_runway: authorization === `Bearer ${nextToken}` ? 5 : 999 });
      }
      return response([]);
    });
    const { result } = renderHook(() => ({
      auth: useAuth(), dashboard: useDashboardData(), ledger: useTransactionsLedger(),
    }), { wrapper });
    await waitFor(() => expect(fetchSpy.mock.calls.some(([url]) => String(url).endsWith('/auth/refresh'))).toBe(true));
    let logout!: Promise<void>;
    act(() => { logout = result.current.auth.logout(); });
    await act(async () => { await result.current.auth.login('test@example.com', 'password'); });
    await waitFor(() => expect(result.current.dashboard.summary?.daily_safe_runway).toBe(5));
    await act(async () => { refresh.resolve(response({ access_token: 'obsolete-token' })); });
    expect(apiClient.getAuthToken()).toBe(nextToken);
    await act(async () => { await result.current.dashboard.refreshAll(); });
    expect(result.current.dashboard.summary?.daily_safe_runway).toBe(5);
    await act(async () => {
      logoutResponse.resolve(response({ detail: 'Old logout expired' }, 401));
      await logout;
    });
    expect(apiClient.getAuthToken()).toBe(nextToken);
    expect(result.current.auth.user?.id).toBe(nextProfile.id);
    expect(result.current.auth.isAuthenticated).toBe(true);
    expect(result.current.dashboard.error).toBeNull();
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/dashboard/summary'))).toHaveLength(3);
  });

  it('keeps both hooks isolated through a batched same-user same-token relogin', async () => {
    apiClient.setAuthToken('same-token');
    const summary = {
      total_liquid_cash: 100, vault_locked_cash: 0, operational_free_cash: 100,
      days_remaining: 10, daily_safe_runway: 10, health_status: 'HEALTHY', upcoming_bills: [],
    };
    const oldDashboard = deferred<typeof summary>();
    const newDashboard = deferred<typeof summary>();
    const oldLedger = deferred<any>();
    const newLedger = deferred<any>();
    const summaryRequests = [oldDashboard, newDashboard];
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/me') return profile as any;
      if (endpoint === '/auth/login') return { access_token: 'same-token' } as any;
      if (endpoint === '/auth/logout') return {} as any;
      if (endpoint === '/dashboard/summary') return summaryRequests.shift()!.promise as any;
      return [] as any;
    });
    vi.spyOn(apiClient, 'getTransactions').mockReturnValueOnce(oldLedger.promise).mockReturnValueOnce(newLedger.promise);
    const { result } = renderHook(() => ({
      auth: useAuth(), dashboard: useDashboardData(), ledger: useTransactionsLedger(),
    }), { wrapper });
    await waitFor(() => expect(result.current.auth.isAuthenticated).toBe(true));
    const oldUser = result.current.auth.user;
    await act(async () => {
      await result.current.auth.logout();
      await result.current.auth.login('test@example.com', 'password');
    });
    expect(result.current.auth.user).not.toBe(oldUser);
    expect(result.current.auth.user?.id).toBe('same-user');
    expect(result.current.auth.token).toBe('same-token');
    await act(async () => {
      oldDashboard.resolve(summary);
      oldLedger.reject(new Error('Old ledger failure'));
    });
    expect(result.current.dashboard.summary).toBeNull();
    expect(result.current.dashboard.lastUpdatedAt).toBeNull();
    expect(result.current.dashboard.refreshKey).toBe(0);
    expect(result.current.dashboard.isLoading).toBe(true);
    expect(result.current.ledger.error).toBeNull();
    expect(result.current.ledger.isLoading).toBe(true);
    await act(async () => {
      newDashboard.resolve({ ...summary, daily_safe_runway: 5 });
      newLedger.resolve([]);
    });
    expect(result.current.dashboard.summary?.daily_safe_runway).toBe(5);
    expect(result.current.dashboard.hasLoaded).toBe(true);
    expect(result.current.ledger.transactions).toEqual([]);
    expect(result.current.ledger.isLoading).toBe(false);
  });

  it('throws an error when useAuth is used outside AuthProvider', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => {
      renderHook(() => useAuth());
    }).toThrow('useAuth must be used within an AuthProvider');
    consoleErrorSpy.mockRestore();
  });

  it('initializes in unauthenticated state when no token is present', async () => {
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch');

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);
    expect(apiFetchSpy).not.toHaveBeenCalled();
  });

  it('bootstraps user session when a valid token exists in storage', async () => {
    apiClient.setAuthToken('existing-jwt-token');

    const mockProfile = {
      id: 'usr-123',
      email: 'alex@example.com',
      full_name: 'Alex Johnson',
      telegram_chat_id: 998877,
    };

    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/me') {
        return mockProfile as any;
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.token).toBe('existing-jwt-token');
    expect(result.current.user).toEqual(mockProfile);
  });

  it('clears token and resets state if session bootstrap fails with 401/error', async () => {
    apiClient.setAuthToken('expired-jwt-token');

    vi.spyOn(apiClient, 'apiFetch').mockRejectedValue(new Error('Unauthorized'));

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(apiClient.getAuthToken()).toBeNull();
  });

  it('logs in successfully, saves token, and fetches user profile', async () => {
    const mockProfile = {
      id: 'usr-456',
      email: 'siti@example.com',
      full_name: 'Siti Rahma',
      telegram_chat_id: null,
    };

    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/login') {
        return { access_token: 'new-login-token' } as any;
      }
      if (endpoint === '/auth/me') {
        return mockProfile as any;
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      await result.current.login('siti@example.com', 'secretpass');
    });

    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.token).toBe('new-login-token');
    expect(result.current.user).toEqual(mockProfile);
    expect(apiClient.getAuthToken()).toBe('new-login-token');
  });

  it('propagates login failure without persisting invalid token', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockRejectedValue(new Error('Invalid email or password'));

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await expect(
      act(async () => {
        await result.current.login('wrong@example.com', 'badpass');
      })
    ).rejects.toThrow('Invalid email or password');

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(apiClient.getAuthToken()).toBeNull();
  });

  it('registers successfully, saves token, and sets user profile', async () => {
    const mockUser = {
      id: 'usr-789',
      email: 'budi@example.com',
      full_name: 'Budi Santoso',
      telegram_chat_id: null,
    };

    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/register') {
        return {
          access_token: 'new-register-token',
          token_type: 'bearer',
          user: mockUser,
        } as any;
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      await result.current.register('budi@example.com', 'mypassword', 'Budi Santoso');
    });

    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.token).toBe('new-register-token');
    expect(result.current.user).toEqual(mockUser);
    expect(apiClient.getAuthToken()).toBe('new-register-token');
  });

  it('logs out and clears all auth state and stored token', async () => {
    apiClient.setAuthToken('active-token');

    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({
      id: 'usr-111',
      email: 'test@example.com',
      full_name: 'Test User',
      telegram_chat_id: null,
    } as any);

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });

    await act(async () => {
      await result.current.logout();
    });

    expect(apiFetchSpy).toHaveBeenCalledWith('/auth/logout', { method: 'POST' });
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(apiClient.getAuthToken()).toBeNull();
  });

  it('logs out and clears auth state even if server logout request fails', async () => {
    apiClient.setAuthToken('active-token');

    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/me') {
        return {
          id: 'usr-111',
          email: 'test@example.com',
          full_name: 'Test User',
          telegram_chat_id: null,
        } as any;
      }
      if (endpoint === '/auth/logout') {
        throw new Error('Network error');
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    );

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(result.current.isAuthenticated).toBe(true);
    });

    await act(async () => {
      await result.current.logout();
    });

    expect(apiFetchSpy).toHaveBeenCalledWith('/auth/logout', { method: 'POST' });
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(apiClient.getAuthToken()).toBeNull();
  });

  it('keeps isLoading false throughout login() and register() requests including failures', async () => {
    const loginDeferred = deferred<{ access_token: string }>();
    const registerDeferred = deferred<{ access_token: string }>();
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/login') return loginDeferred.promise as any;
      if (endpoint === '/auth/register') return registerDeferred.promise as any;
      return {} as any;
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let pendingLogin!: Promise<void>;
    act(() => {
      pendingLogin = result.current.login('user@rezekify.id', 'wrong-pass');
    });
    expect(result.current.isLoading).toBe(false);

    await act(async () => {
      loginDeferred.reject(new Error('Email atau kata sandi salah.'));
      await expect(pendingLogin).rejects.toThrow('Email atau kata sandi salah.');
    });
    expect(result.current.isLoading).toBe(false);

    let pendingRegister!: Promise<void>;
    act(() => {
      pendingRegister = result.current.register('dup@rezekify.id', 'Secret123', 'Dup User');
    });
    expect(result.current.isLoading).toBe(false);

    await act(async () => {
      registerDeferred.reject(new Error('Email ini sudah terdaftar.'));
      await expect(pendingRegister).rejects.toThrow('Email ini sudah terdaftar.');
    });
    expect(result.current.isLoading).toBe(false);
  });

  it('completeOAuthLogin refreshes token, fetches /auth/me, and authenticates user', async () => {
    vi.spyOn(apiClient, 'refreshAuthToken').mockImplementation(async () => {
      localStorage.setItem('rezekify_auth_token', 'oauth-access-token');
      return 'oauth-access-token';
    });
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/me') {
        return profile as any;
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.completeOAuthLogin?.();
    });

    expect(apiClient.refreshAuthToken).toHaveBeenCalledTimes(1);
    expect(apiFetchSpy).toHaveBeenCalledWith('/auth/me');
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.token).toBe('oauth-access-token');
    expect(result.current.user).toEqual(profile);
  });

  it('completeOAuthLogin clears token and rejects with Indonesian message when refresh returns null', async () => {
    apiClient.setAuthToken('stale-token');
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/me') {
        return profile as any;
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));

    vi.spyOn(apiClient, 'refreshAuthToken').mockResolvedValueOnce(null);

    await act(async () => {
      await expect(result.current.completeOAuthLogin!()).rejects.toThrow(
        'Sesi masuk Google tidak ditemukan. Silakan coba masuk kembali.'
      );
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
    expect(apiClient.getAuthToken()).toBeNull();
  });

  it('ignores stale completeOAuthLogin completion when logout fires while pending', async () => {
    const pendingRefresh = deferred<string | null>();
    vi.spyOn(apiClient, 'refreshAuthToken').mockReturnValue(pendingRefresh.promise);
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({} as any);

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let pendingOAuth!: Promise<void>;
    act(() => {
      pendingOAuth = result.current.completeOAuthLogin!();
    });

    await act(async () => {
      await result.current.logout();
    });

    await act(async () => {
      localStorage.setItem('rezekify_auth_token', 'obsolete-oauth-token');
      pendingRefresh.resolve('obsolete-oauth-token');
      await pendingOAuth;
    });

    expect(apiFetchSpy).toHaveBeenCalledTimes(1);
    expect(apiFetchSpy).toHaveBeenCalledWith('/auth/logout', { method: 'POST' });
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
  });

  it('refreshUser updates user state and ignores stale completion after logout', async () => {
    apiClient.setAuthToken('active-token');
    let callCount = 0;
    const staleRefresh = deferred<typeof profile>();
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint) => {
      if (endpoint === '/auth/me') {
        callCount += 1;
        if (callCount === 1) return profile as any;
        if (callCount === 2) return { ...profile, full_name: 'Nama Baru' } as any;
        return staleRefresh.promise as any;
      }
      return {} as any;
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isAuthenticated).toBe(true));

    await act(async () => {
      await result.current.refreshUser?.();
    });
    expect(result.current.user?.full_name).toBe('Nama Baru');

    let pendingRefresh!: Promise<void>;
    act(() => {
      pendingRefresh = result.current.refreshUser!();
    });
    await act(async () => {
      await result.current.logout();
    });
    await act(async () => {
      staleRefresh.resolve({ ...profile, full_name: 'Stale Name' });
      await pendingRefresh;
    });

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.user).toBeNull();
  });
});
