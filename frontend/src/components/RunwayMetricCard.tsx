import React from 'react';
import { Chip, Progress, Card, CardBody, Button } from '@heroui/react';
import { Gauge, ShieldCheck, AlertCircle, AlertTriangle, Lock, Wallet } from 'lucide-react';
import { DashboardSummaryResponse } from '../types/api';

interface Props {
  summary: (DashboardSummaryResponse | any) | null;
  isLoading?: boolean;
  onSimulatePurchase?: () => void;
  onOpenAuth?: () => void;
}

export const RunwayMetricCard: React.FC<Props> = ({ summary, isLoading, onOpenAuth }) => {
  if (isLoading) {
    return (
      <Card
        data-testid="runway-skeleton"
        aria-busy="true"
        className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-xl shadow-black/5 animate-pulse select-none"
      >
        <CardBody className="p-5 md:p-6 text-slate-900 dark:text-white flex flex-col justify-between min-h-[260px]">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
                <div className="h-4 w-48 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
              </div>
              <div className="h-6 w-32 bg-slate-200 dark:bg-zinc-900 rounded-full" />
            </div>

            <div className="my-4 space-y-2">
              <div className="h-10 sm:h-12 w-64 bg-slate-200 dark:bg-zinc-900 rounded-2xl" />
              <div className="h-3 w-80 bg-slate-100 dark:bg-zinc-900/60 rounded-xl" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6 pt-5 border-t border-slate-200/80 dark:border-zinc-800/80 mt-4">
            <div className="space-y-1.5">
              <div className="h-3 w-28 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
              <div className="h-6 w-36 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
            </div>
            <div className="space-y-1.5 border-l border-slate-200/80 dark:border-zinc-800/80 pl-6">
              <div className="h-3 w-32 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
              <div className="h-6 w-36 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
            </div>
          </div>
        </CardBody>
      </Card>
    );
  }

  if (!summary) {
    if (onOpenAuth) {
      return (
        <Card className="bg-white/80 dark:bg-[#141417] backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-xl shadow-black/5 select-none text-left">
          <CardBody className="p-5 md:p-6 text-slate-900 dark:text-white flex flex-col justify-between min-h-[260px]">
            <div>
              <div className="flex items-center gap-2 mb-3">
                <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-500">
                  <Gauge className="w-5 h-5" />
                </div>
                <h2 className="font-extrabold text-sm text-slate-700 dark:text-slate-300">Batas Belanja Harian (Runway)</h2>
              </div>
              <p className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white mt-3">
                Akses Telemetri Keuangan
              </p>
              <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium mt-2 leading-relaxed max-w-md">
                Masuk atau daftarkan akun Anda untuk mengaktifkan telemetri batas belanja harian bebas risiko dan pemantauan kas.
              </p>
            </div>
            <Button
              onPress={onOpenAuth}
              className="mt-6 bg-gradient-to-r from-[#0F766E] to-[#10B981] hover:from-[#0F766E]/90 hover:to-[#10B981]/90 text-white text-xs sm:text-sm font-extrabold py-2.5 px-5 rounded-xl flex items-center justify-center gap-2 transition-all shadow-lg shadow-emerald-900/25 w-fit active:scale-95 min-h-[40px]"
            >
              Masuk / Buat Akun
            </Button>
          </CardBody>
        </Card>
      );
    }

    return (
      <Card
        data-testid="runway-skeleton"
        aria-busy="true"
        className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-xl shadow-black/5 animate-pulse select-none"
      >
        <CardBody className="p-5 md:p-6 text-slate-900 dark:text-white flex flex-col justify-between min-h-[260px]">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
                <div className="h-4 w-48 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
              </div>
              <div className="h-6 w-32 bg-slate-200 dark:bg-zinc-900 rounded-full" />
            </div>

            <div className="my-4 space-y-2">
              <div className="h-10 sm:h-12 w-64 bg-slate-200 dark:bg-zinc-900 rounded-2xl" />
              <div className="h-3 w-80 bg-slate-100 dark:bg-zinc-900/60 rounded-xl" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6 pt-5 border-t border-slate-200/80 dark:border-zinc-800/80 mt-4">
            <div className="space-y-1.5">
              <div className="h-3 w-28 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
              <div className="h-6 w-36 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
            </div>
            <div className="space-y-1.5 border-l border-slate-200/80 dark:border-zinc-800/80 pl-6">
              <div className="h-3 w-32 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
              <div className="h-6 w-36 bg-slate-200 dark:bg-zinc-900 rounded-xl" />
            </div>
          </div>
        </CardBody>
      </Card>
    );
  }

  const healthStatus: 'HEALTHY' | 'WARNING' | 'CRITICAL' =
    summary.health_status || summary.status || 'HEALTHY';

  const statusConfig = {
    HEALTHY: {
      color: 'success' as const,
      label: 'Aman Terkendali',
      icon: ShieldCheck,
      glowStyle: 'border-2 border-emerald-500/30 shadow-xl shadow-emerald-500/10',
      valueColor: 'text-emerald-700 dark:text-emerald-400',
    },
    WARNING: {
      color: 'warning' as const,
      label: 'Mode Waspada',
      icon: AlertTriangle,
      glowStyle: 'border-2 border-amber-500/30 shadow-xl shadow-amber-500/10',
      valueColor: 'text-amber-800 dark:text-amber-400',
    },
    CRITICAL: {
      color: 'danger' as const,
      label: 'Mode Hemat Ketat',
      icon: AlertCircle,
      glowStyle: 'border-2 border-rose-500/30 shadow-xl shadow-rose-500/10',
      valueColor: 'text-rose-700 dark:text-rose-400',
    },
  }[healthStatus] || {
    color: 'success' as const,
    label: 'Aman Terkendali',
    icon: ShieldCheck,
    glowStyle: 'border-2 border-emerald-500/30 shadow-xl shadow-emerald-500/10',
    valueColor: 'text-emerald-700 dark:text-emerald-400',
  };

  const StatusIcon = statusConfig.icon;
  const dailyRunway = summary.daily_safe_runway ?? summary.daily_runway ?? 0;
  const daysRemaining = summary.days_remaining ?? 0;
  const operationalFreeCash = summary.operational_free_cash ?? summary.safe_to_spend_today ?? summary.total_liquid_balance ?? 0;
  const vaultLockedCash = summary.vault_locked_cash ?? summary.total_allocated_vaults ?? 0;

  return (
    <Card className={`bg-white/80 dark:bg-[#141417] backdrop-blur-2xl ${statusConfig.glowStyle} rounded-[28px] relative overflow-hidden transition-all duration-300 select-none text-left`}>
      <CardBody className="p-5 md:p-6 text-slate-900 dark:text-white flex flex-col justify-between">
        <div>
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-500 shadow-xs">
                <Gauge className="w-5 h-5" />
              </div>
              <h2 className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-white">Batas Belanja Harian (Runway)</h2>
            </div>
            <Chip
              color={statusConfig.color}
              variant="flat"
              size="sm"
              startContent={<StatusIcon className="w-3.5 h-3.5" />}
              className="font-extrabold text-xs"
            >
              {statusConfig.label}
            </Chip>
          </div>

          {/* Big Safe Runway Metric */}
          <div className="my-3">
            <p
              data-testid="runway-daily-value"
              className={`text-3xl sm:text-4xl md:text-5xl font-extrabold tracking-tight tabular-nums font-mono ${statusConfig.valueColor}`}
            >
              Rp {dailyRunway.toLocaleString('id-ID')}
              <span className="text-base sm:text-lg md:text-xl font-bold text-slate-500 dark:text-zinc-400 ml-1.5 font-sans">/ hari</span>
            </p>
            <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium mt-2">
              Jatah belanja bebas risiko untuk <strong className="font-extrabold text-slate-900 dark:text-white">{daysRemaining} hari ke depan</strong> hingga siklus inflow berikutnya.
            </p>
            <Progress
              size="sm"
              radius="full"
              value={daysRemaining ? Math.min(100, Math.max(0, (daysRemaining / 30) * 100)) : 0}
              color={statusConfig.color}
              aria-label="Progres Hari Runway"
              className="mt-3 opacity-90"
            />
          </div>
        </div>

        {/* Typographic stat columns with subtle dividers */}
        <div className="grid grid-cols-2 gap-6 pt-5 border-t border-slate-200/80 dark:border-zinc-800/80 mt-4">
          <div>
            <span className="text-xs text-slate-500 dark:text-zinc-400 flex items-center gap-1.5 mb-1 font-bold">
              <Wallet className="w-3.5 h-3.5 text-emerald-500" /> Kas Bebas Pakai
            </span>
            <p className="text-base sm:text-lg font-extrabold tabular-nums font-mono text-emerald-700 dark:text-emerald-400">
              Rp {operationalFreeCash.toLocaleString('id-ID')}
            </p>
          </div>
          <div className="border-l border-slate-200/80 dark:border-zinc-800/80 pl-6">
            <span className="text-xs text-slate-500 dark:text-zinc-400 flex items-center gap-1.5 mb-1 font-bold">
              <Lock className="w-3.5 h-3.5 text-amber-500" /> Cadangan Terkunci
            </span>
            <p className="text-base sm:text-lg font-extrabold tabular-nums font-mono text-amber-800 dark:text-amber-400">
              Rp {vaultLockedCash.toLocaleString('id-ID')}
            </p>
          </div>
        </div>
      </CardBody>
    </Card>
  );
};