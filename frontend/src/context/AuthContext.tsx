import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { apiFetch, getAuthToken, setAuthToken, clearAuthToken } from '../services/apiClient';
import { GenericMessageResponse } from '../types/api';

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  telegram_chat_id?: number | null;
}

export interface AuthContextType {
  user: UserProfile | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, fullName: string) => Promise<void>;
  logout: () => Promise<void>;
  forgotPassword?: (email: string) => Promise<string>;
  resetPassword?: (email: string, otpCode: string, newPassword: string) => Promise<string>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(getAuthToken());
  const [isLoading, setIsLoading] = useState<boolean>(() => Boolean(getAuthToken()));

  const authVersion = useRef(0);
  const mounted = useRef(false);
  const isCurrent = (version: number) => mounted.current && authVersion.current === version;

  useEffect(() => {
    mounted.current = true;
    const version = ++authVersion.current;
    const initAuth = async () => {
      const storedToken = getAuthToken();
      if (!storedToken) {
        setUser(null);
        setToken(null);
        setIsLoading(false);
        return;
      }

      try {
        const userProfile = await apiFetch<UserProfile>('/auth/me');
        if (isCurrent(version) && getAuthToken()) {
          setUser({ ...userProfile });
          setToken(getAuthToken());
        }
      } catch {
        if (isCurrent(version)) {
          clearAuthToken();
          setUser(null);
          setToken(null);
        }
      } finally {
        if (isCurrent(version)) setIsLoading(false);
      }
    };

    void initAuth();

    return () => {
      mounted.current = false;
      ++authVersion.current;
    };
  }, []);

  const login = async (email: string, password: string): Promise<void> => {
    if (!mounted.current) return;
    const version = ++authVersion.current;
    setIsLoading(true);
    try {
      const res = await apiFetch<{ access_token: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      if (!isCurrent(version)) return;
      setAuthToken(res.access_token);
      const userProfile = await apiFetch<UserProfile>('/auth/me');
      if (!isCurrent(version) || !getAuthToken()) return;
      // A new profile identity distinguishes even a same-user, same-token relogin.
      setUser({ ...userProfile });
      setToken(getAuthToken());
    } catch (err) {
      if (!isCurrent(version)) return;
      clearAuthToken();
      setUser(null);
      setToken(null);
      throw err;
    } finally {
      if (isCurrent(version)) setIsLoading(false);
    }
  };

  const register = async (email: string, password: string, fullName: string): Promise<void> => {
    if (!mounted.current) return;
    const version = ++authVersion.current;
    setIsLoading(true);
    try {
      const res = await apiFetch<{
        access_token: string;
        token_type?: string;
        user?: UserProfile;
      }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, password, full_name: fullName }),
      });

      if (!isCurrent(version)) return;
      setAuthToken(res.access_token);
      let userProfile = res.user;
      if (!userProfile) {
        userProfile = await apiFetch<UserProfile>('/auth/me');
      }
      if (!isCurrent(version) || !getAuthToken()) return;
      setUser({ ...userProfile });
      setToken(getAuthToken());
    } catch (err) {
      if (!isCurrent(version)) return;
      clearAuthToken();
      setUser(null);
      setToken(null);
      throw err;
    } finally {
      if (isCurrent(version)) setIsLoading(false);
    }
  };

  const logout = async (): Promise<void> => {
    ++authVersion.current;
    // apiFetch captures the current credential synchronously, before local eviction.
    const request = apiFetch('/auth/logout', { method: 'POST' });
    clearAuthToken();
    setUser(null);
    setToken(null);
    setIsLoading(false);
    try {
      await request;
    } catch {
      // Local eviction is final; a late response must not touch a new session.
    }
  };

  const forgotPassword = async (email: string): Promise<string> => {
    const res = await apiFetch<GenericMessageResponse>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    return res.message;
  };

  const resetPassword = async (email: string, otpCode: string, newPassword: string): Promise<string> => {
    const res = await apiFetch<GenericMessageResponse>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email, otp_code: otpCode, new_password: newPassword }),
    });
    return res.message;
  };

  const value: AuthContextType = {
    user,
    token,
    isAuthenticated: Boolean(user && token),
    isLoading,
    login,
    register,
    logout,
    forgotPassword,
    resetPassword,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
