import React, { useState } from 'react';
import { Button } from '@heroui/react';
import {
  Activity,
  AlertCircle,
  KeyRound,
  Search,
  Shield,
  ShieldAlert,
  Timer,
  Users,
} from 'lucide-react';
import { updateAdminUserQuota } from '../../services/adminApi';
import type {
  AdminOverviewResponse,
  AdminUserItemResponse,
  AdminUsersListResponse,
} from '../../types/api';
import { normalizeApiError } from '../../utils/errorMessages';

export interface MonitorAndUsersTabProps {
  overview: AdminOverviewResponse | null;
  usersData: AdminUsersListResponse | null;
  currentUserId?: string;
  onSearchUsers: (search?: string) => Promise<void>;
  onUserUpdated: (updated: AdminUserItemResponse) => void;
  onRefreshOverview: () => Promise<void>;
}

export const MonitorAndUsersTab: React.FC<MonitorAndUsersTabProps> = ({
  overview,
  usersData,
  currentUserId,
  onSearchUsers,
  onUserUpdated,
  onRefreshOverview,
}) => {
  const [searchInput, setSearchInput] = useState('');
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [editingLimitUserId, setEditingLimitUserId] = useState<string | null>(null);
  const [customLimitInput, setCustomLimitInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setErrorMsg(null);
      await onSearchUsers(searchInput);
    } catch (err) {
      setErrorMsg(normalizeApiError(err, 'Daftar pengguna gagal dimuat.'));
    }
  };

  const handleUserAction = async (
    userId: string,
    payload: Parameters<typeof updateAdminUserQuota>[1]
  ) => {
    try {
      setBusyUserId(userId);
      setErrorMsg(null);
      const updated = await updateAdminUserQuota(userId, payload);
      onUserUpdated(updated);
      await onRefreshOverview();
      if (editingLimitUserId === userId) {
        setEditingLimitUserId(null);
      }
    } catch (err) {
      setErrorMsg(normalizeApiError(err, 'Perubahan kuota atau peran pengguna gagal disimpan.'));
    } finally {
      setBusyUserId(null);
    }
  };

  const handleSaveCustomLimit = async (userId: string) => {
    const trimmed = customLimitInput.trim();
    if (!trimmed) {
      await handleUserAction(userId, { custom_daily_ai_limit: null });
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
      setErrorMsg('Batas harian khusus harus berupa bilangan bulat antara 1 dan 100.000 (atau kosongkan untuk bawaan platform).');
      return;
    }
    await handleUserAction(userId, { custom_daily_ai_limit: parsed });
  };

  const users = usersData?.items ?? [];

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs font-extrabold text-slate-600 dark:text-zinc-400">
            <span>Permintaan Shared Hari Ini</span>
            <Activity className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <p className="text-2xl font-black font-mono tabular-nums text-slate-900 dark:text-white">
            {overview?.requests_today ?? 0}
          </p>
          <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium">
            Batas global:{' '}
            {overview && overview.global_daily_cap > 0
              ? `${overview.global_daily_cap.toLocaleString('id-ID')} / hari`
              : 'Tanpa batas global'}
          </p>
        </div>

        <div className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs font-extrabold text-slate-600 dark:text-zinc-400">
            <span>Blokir Guardrail Hari Ini</span>
            <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
          </div>
          <p className="text-2xl font-black font-mono tabular-nums text-slate-900 dark:text-white">
            {overview?.guardrail_blocked_today ?? 0}
          </p>
          <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium">
            Permintaan di luar topik atau tidak aman yang ditahan sebelum memanggil AI.
          </p>
        </div>

        <div className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs font-extrabold text-slate-600 dark:text-zinc-400">
            <span>Batas Laju Terpicu</span>
            <Timer className="w-4 h-4 text-rose-600 dark:text-rose-400" />
          </div>
          <p className="text-2xl font-black font-mono tabular-nums text-slate-900 dark:text-white">
            {overview?.rate_limited_today ?? 0}
          </p>
          <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium">
            Permintaan ditahan karena melebihi batas burst per menit hari ini.
          </p>
        </div>

        <div className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs font-extrabold text-slate-600 dark:text-zinc-400">
            <span>Status Kunci Shared</span>
            <KeyRound className="w-4 h-4 text-teal-600 dark:text-teal-400" />
          </div>
          <p className="text-2xl font-black font-mono tabular-nums text-slate-900 dark:text-white">
            {overview?.healthy_keys_count ?? 0} Sehat
          </p>
          <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium">
            {overview?.cooldown_keys_count ?? 0} Cooldown · {overview?.disabled_keys_count ?? 0} Nonaktif
          </p>
        </div>
      </div>

      {/* Provider Health Strip */}
      {overview && overview.providers.length > 0 && (
        <section className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 space-y-3">
          <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
            Kesehatan Provider Shared AI
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {overview.providers.map((p) => (
              <div
                key={p.id}
                className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                    {p.name}
                  </span>
                  <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-white dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300">
                    {p.protocol}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium">
                  Kunci sehat: {p.healthy_keys_count} · Cooldown: {p.cooldown_keys_count} · Model aktif: {p.enabled_models_count}/{p.total_models_count}
                </p>
                {p.max_cooldown_remaining_seconds > 0 && (
                  <p className="text-[11px] text-amber-800 dark:text-amber-300 font-bold">
                    Sisa cooldown maks: {p.max_cooldown_remaining_seconds} dtk
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Searchable Users Table */}
      <section className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Daftar Pengguna &amp; Override Kuota ({usersData?.total ?? users.length})
              </h3>
              <p className="text-xs text-slate-600 dark:text-zinc-400">
                Cari pengguna dan berikan bonus kuota, reset pemakaian hari ini, atau atur batas harian khusus.
              </p>
            </div>
          </div>

          <form onSubmit={(e) => void handleSearchSubmit(e)} className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-600 dark:text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Cari nama atau email pengguna..."
                aria-label="Cari pengguna"
                className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-900 dark:text-zinc-100 min-h-[38px] outline-none"
              />
            </div>
            <Button
              type="submit"
              size="sm"
              className="min-h-[38px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
            >
              Cari
            </Button>
          </form>
        </div>

        {users.length === 0 ? (
          <p className="text-xs text-slate-600 dark:text-zinc-400 py-4 text-center font-medium">
            Tidak ada pengguna yang cocok dengan pencarian Anda.
          </p>
        ) : (
          <div className="space-y-2.5">
            {users.map((item) => {
              const isSelf = item.id === currentUserId;
              const isBusy = busyUserId === item.id;
              const isEditingLimit = editingLimitUserId === item.id;

              return (
                <div
                  key={item.id}
                  data-testid={`admin-user-row-${item.id}`}
                  className="p-4 rounded-2xl bg-slate-50/90 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 space-y-3"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
                          {item.full_name}
                        </span>
                        {item.is_admin && (
                          <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 inline-flex items-center gap-1">
                            <Shield className="w-3 h-3" /> Admin
                          </span>
                        )}
                        {item.custom_daily_ai_limit != null && (
                          <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-teal-500/15 text-teal-800 dark:text-teal-300 border border-teal-500/30">
                            Batas Khusus: {item.custom_daily_ai_limit}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-zinc-400 truncate">{item.email}</p>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold text-slate-700 dark:text-zinc-300 tabular-nums">
                        <span>
                          Terpakai: {item.used_today} / {item.effective_limit}
                        </span>
                        <span>Bonus: +{item.bonus_today}</span>
                        <span>Sisa: {item.remaining_today}</span>
                        <span className="text-slate-600 dark:text-zinc-400">
                          Guardrail: {item.guardrail_blocked_today} · Limit: {item.rate_limited_today}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUserAction(item.id, { bonus_delta: 10 })}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-extrabold disabled:opacity-50"
                      >
                        +10 Kuota
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUserAction(item.id, { reset_today_usage: true })}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 text-[11px] font-extrabold disabled:opacity-50"
                      >
                        Reset Hari Ini
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingLimitUserId(isEditingLimit ? null : item.id);
                          setCustomLimitInput(
                            item.custom_daily_ai_limit != null ? String(item.custom_daily_ai_limit) : ''
                          );
                        }}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 text-[11px] font-extrabold disabled:opacity-50"
                      >
                        Atur Batas
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || isSelf}
                        title={
                          isSelf
                            ? 'Anda tidak dapat mencabut status admin akun Anda sendiri.'
                            : item.is_admin
                              ? 'Cabut hak admin pengguna ini'
                              : 'Jadikan pengguna ini admin'
                        }
                        onClick={() => void handleUserAction(item.id, { is_admin: !item.is_admin })}
                        className={`min-h-[38px] px-3 py-1.5 rounded-xl text-[11px] font-extrabold border disabled:opacity-40 disabled:cursor-not-allowed ${
                          item.is_admin
                            ? 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
                            : 'bg-teal-50 dark:bg-teal-500/15 text-teal-800 dark:text-teal-300 border-teal-200 dark:border-teal-500/30'
                        }`}
                      >
                        {item.is_admin ? 'Cabut Admin' : 'Jadikan Admin'}
                      </button>
                    </div>
                  </div>

                  {isEditingLimit && (
                    <div className="pt-2 border-t border-slate-200/80 dark:border-zinc-800/80 flex flex-wrap items-end gap-2">
                      <div>
                        <label
                          htmlFor={`custom-limit-${item.id}`}
                          className="block text-[11px] font-extrabold text-slate-700 dark:text-zinc-300 mb-1"
                        >
                          Batas harian khusus (kosongkan untuk bawaan platform)
                        </label>
                        <input
                          id={`custom-limit-${item.id}`}
                          type="number"
                          min={1}
                          max={100000}
                          value={customLimitInput}
                          onChange={(e) => setCustomLimitInput(e.target.value)}
                          placeholder="Contoh: 100"
                          className="w-56 bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 dark:text-zinc-100 min-h-[38px] outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSaveCustomLimit(item.id)}
                        className="min-h-[38px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
                      >
                        Simpan Batas
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingLimitUserId(null)}
                        className="min-h-[38px] px-3 rounded-xl text-xs font-bold text-slate-600 dark:text-zinc-300"
                      >
                        Batal
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Recent Admin Audit Logs */}
      <section className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 sm:p-6 space-y-3">
        <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
          Catatan Aktivitas Admin Terbaru
        </h3>
        {!overview || overview.admin_audit_logs.length === 0 ? (
          <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
            Belum ada catatan perubahan admin hari ini.
          </p>
        ) : (
          <div className="space-y-2">
            {overview.admin_audit_logs.map((log) => (
              <div
                key={log.id}
                className="p-3 rounded-2xl bg-slate-50 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="font-mono font-extrabold text-emerald-700 dark:text-emerald-400">
                    {log.action}
                  </span>
                  <span className="text-slate-600 dark:text-zinc-400">
                    oleh {log.admin_email || 'Admin'}
                  </span>
                  {log.target_type && (
                    <span className="text-[11px] text-slate-600 dark:text-zinc-400 font-mono">
                      ({log.target_type})
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-slate-600 dark:text-zinc-400 font-mono tabular-nums">
                  {new Date(log.created_at).toLocaleString('id-ID')}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
