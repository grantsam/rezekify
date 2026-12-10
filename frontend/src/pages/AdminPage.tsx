import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@heroui/react';
import { Activity, AlertCircle, ArrowLeft, Cpu, Loader2, ShieldCheck, Sliders } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  getAdminOverview,
  getPlatformConfig,
  listAdminUsers,
  listSharedProviders,
} from '../services/adminApi';
import type {
  AdminOverviewResponse,
  AdminUserItemResponse,
  AdminUsersListResponse,
  PlatformAIConfigResponse,
  SharedProviderResponse,
} from '../types/api';
import { normalizeApiError } from '../utils/errorMessages';
import { SharedProvidersTab } from '../components/admin/SharedProvidersTab';
import { QuotaAndRateLimitTab } from '../components/admin/QuotaAndRateLimitTab';
import { MonitorAndUsersTab } from '../components/admin/MonitorAndUsersTab';

type AdminTabId = 'providers' | 'quota' | 'monitor';

const ADMIN_TABS: ReadonlyArray<{ id: AdminTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'providers', label: 'Provider & Model Shared', icon: Cpu },
  { id: 'quota', label: 'Kuota & Rate Limit', icon: Sliders },
  { id: 'monitor', label: 'Monitor Pameran & User', icon: Activity },
];

export const AdminPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<AdminTabId>('providers');
  const [providers, setProviders] = useState<SharedProviderResponse[]>([]);
  const [config, setConfig] = useState<PlatformAIConfigResponse | null>(null);
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [usersData, setUsersData] = useState<AdminUsersListResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadAllAdminData = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const [overviewRes, providersRes, configRes, usersRes] = await Promise.all([
        getAdminOverview(),
        listSharedProviders(),
        getPlatformConfig(),
        listAdminUsers(),
      ]);
      setOverview(overviewRes);
      setProviders(providersRes);
      setConfig(configRes);
      setUsersData(usersRes);
    } catch (err) {
      setLoadError(
        normalizeApiError(
          err,
          'Data Panel Admin gagal dimuat karena kendala sementara. Muat ulang halaman lalu coba lagi.'
        )
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAllAdminData();
  }, [loadAllAdminData]);

  const refreshProvidersAndOverview = useCallback(async () => {
    const [providersRes, overviewRes] = await Promise.all([
      listSharedProviders(),
      getAdminOverview(),
    ]);
    setProviders(providersRes);
    setOverview(overviewRes);
  }, []);

  const handleSearchUsers = useCallback(async (search?: string) => {
    const res = await listAdminUsers(search);
    setUsersData(res);
  }, []);

  const handleUserUpdated = useCallback((updated: AdminUserItemResponse) => {
    setUsersData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) => (item.id === updated.id ? updated : item)),
          }
        : prev
    );
  }, []);

  const handleRefreshOverview = useCallback(async () => {
    const overviewRes = await getAdminOverview();
    setOverview(overviewRes);
  }, []);

  const isPaused = Boolean(config?.is_shared_ai_paused ?? overview?.is_shared_ai_paused);

  return (
    <div className="min-h-[var(--vvh,100dvh)] bg-slate-50 dark:bg-[#0c0c0e] text-slate-900 dark:text-zinc-100">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Header */}
        <header className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              <h1 className="text-lg sm:text-xl font-black tracking-tight text-slate-900 dark:text-white">
                Panel Admin Rezekify
              </h1>
              {isPaused && (
                <span className="text-[11px] font-extrabold px-2.5 py-0.5 rounded-lg bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                  Shared AI Dijeda
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-zinc-400 font-medium">
              Kelola provider Shared AI, kunci rotasi otomatis, batas kuota harian, dan pantau penggunaan pameran Anda.
            </p>
          </div>

          <Button
            type="button"
            variant="flat"
            onPress={() => navigate('/dashboard')}
            className="min-h-[40px] px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-slate-800 dark:text-zinc-100 border border-slate-200 dark:border-zinc-800 text-xs font-extrabold shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Kembali ke Dashboard</span>
          </Button>
        </header>

        {/* Tabs Navigation */}
        <div
          role="tablist"
          aria-label="Navigasi Panel Admin"
          className="grid grid-cols-1 sm:grid-cols-3 gap-2 bg-white/80 dark:bg-[#141417] p-2 rounded-[24px] border border-slate-200/80 dark:border-zinc-800/80"
        >
          {ADMIN_TABS.map((tab) => {
            const Icon = tab.icon;
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[42px] px-4 py-2.5 rounded-2xl text-xs font-extrabold flex items-center justify-center gap-2 transition-colors ${
                  isSelected
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {loadError && (
          <div
            role="alert"
            className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{loadError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadAllAdminData()}
              className="min-h-[38px] px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-xs"
            >
              Coba Lagi
            </button>
          </div>
        )}

        {isLoading ? (
          <div className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-12 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-7 h-7 animate-spin text-emerald-600" />
            <p className="text-xs font-bold text-slate-600 dark:text-zinc-400">
              Memuat konfigurasi dan pemantauan admin...
            </p>
          </div>
        ) : (
          <div role="tabpanel">
            {activeTab === 'providers' && (
              <SharedProvidersTab
                providers={providers}
                onRefresh={refreshProvidersAndOverview}
              />
            )}

            {activeTab === 'quota' && (
              <QuotaAndRateLimitTab
                config={config}
                onConfigUpdated={(updated) => {
                  setConfig(updated);
                  void handleRefreshOverview();
                }}
              />
            )}

            {activeTab === 'monitor' && (
              <MonitorAndUsersTab
                overview={overview}
                usersData={usersData}
                currentUserId={user?.id}
                onSearchUsers={handleSearchUsers}
                onUserUpdated={handleUserUpdated}
                onRefreshOverview={handleRefreshOverview}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default AdminPage;
