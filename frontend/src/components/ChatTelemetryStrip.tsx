import React from 'react';
import { Loader2, RotateCcw, ArrowLeft } from 'lucide-react';
import { Button } from '@heroui/react';
import { SharedQuotaStatus, TelemetrySnapshot } from '../types/api';

export interface ChatTelemetryStripProps {
  telemetry: TelemetrySnapshot | null;
  onResetChat: () => Promise<void> | void;
  isResetting?: boolean;
  providerLabel?: string;
  sharedQuota?: SharedQuotaStatus | null;
  isCustomAiEnabled?: boolean;
  onNavigateToOverview?: () => void;
}

const formatCurrency = (val: number): string => {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(val);
};

const HEALTH_BADGE_STYLES: Record<string, string> = {
  HEALTHY: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  WARNING: 'bg-amber-500/15 text-amber-800 dark:text-amber-400 border-amber-500/30',
  CRITICAL: 'bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-500/30',
};

const HEALTH_STATUS_LABELS: Record<string, string> = {
  HEALTHY: 'Aman',
  WARNING: 'Waspada',
  CRITICAL: 'Hemat Ketat',
};

function resolveQuotaBadge(
  sharedQuota?: SharedQuotaStatus | null,
  isCustomAiEnabled?: boolean
): { text: string; toneClass: string } | null {
  if (isCustomAiEnabled) {
    return {
      text: 'Kunci Pribadi',
      toneClass: 'bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/30',
    };
  }
  if (!sharedQuota) {
    return null;
  }
  if (sharedQuota.is_paused) {
    return {
      text: 'Shared AI Dijeda',
      toneClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
    };
  }
  if (sharedQuota.remaining_today <= 0 || sharedQuota.is_global_cap_reached) {
    return {
      text: 'Kuota Habis',
      toneClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
    };
  }
  const isLow = sharedQuota.remaining_today <= 5;
  return {
    text: `Kuota Harian: ${sharedQuota.remaining_today}/${sharedQuota.daily_limit}`,
    toneClass: isLow
      ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30'
      : 'bg-slate-100 dark:bg-zinc-800/80 text-slate-700 dark:text-zinc-200 border-slate-200/80 dark:border-zinc-700/80',
  };
}

export const ChatTelemetryStrip: React.FC<ChatTelemetryStripProps> = ({
  telemetry,
  onResetChat,
  isResetting = false,
  providerLabel,
  sharedQuota,
  isCustomAiEnabled = false,
  onNavigateToOverview,
}) => {
  const quotaBadge = resolveQuotaBadge(sharedQuota, isCustomAiEnabled);
  return (
    <header className="w-full px-4 sm:px-6 lg:px-8 py-2.5 sm:py-3 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5 sm:gap-4 text-left select-none">
      <div className="flex items-center justify-between gap-2 sm:contents">
        {onNavigateToOverview && (
          <Button
            size="sm"
            variant="light"
            onPress={onNavigateToOverview}
            aria-label="Kembali ke Ringkasan"
            startContent={<ArrowLeft className="w-4 h-4" />}
            className="text-xs font-bold text-slate-700 dark:text-zinc-200 hover:text-emerald-500 min-h-[38px] px-2.5 sm:px-3 rounded-xl bg-slate-100 dark:bg-zinc-800/80 sm:mr-2 shrink-0 sm:order-1"
          >
            Ringkasan
          </Button>
        )}

        {/* Provider Label, Quota Badge & Reset Chat Button */}
        <div className="flex flex-wrap items-center justify-end gap-2 ml-auto min-w-0 flex-1 sm:flex-none sm:shrink-0 sm:order-3">
          {quotaBadge && (
            <span
              data-testid="shared-quota-badge"
              className={`inline-flex items-center px-2 sm:px-2.5 py-1 rounded-lg text-[10px] sm:text-[11px] font-extrabold tracking-wide border tabular-nums ${quotaBadge.toneClass}`}
            >
              {quotaBadge.text}
            </span>
          )}
          {providerLabel && (
            <span
              data-testid="active-model-badge"
              className="inline-flex items-center px-2 sm:px-2.5 py-1 rounded-lg text-[10px] sm:text-[11px] font-extrabold tracking-wide bg-teal-500/10 text-teal-700 dark:text-teal-400 border border-teal-500/30 whitespace-normal break-words leading-snug text-left min-w-0 flex-1 sm:flex-none sm:max-w-[320px] sm:truncate"
            >
              {providerLabel}
            </span>
          )}
          <button
            type="button"
            onClick={onResetChat}
            disabled={isResetting}
            aria-label="Bersihkan riwayat percakapan"
            title="Bersihkan riwayat percakapan"
            className="min-h-[38px] min-w-[38px] p-2 shrink-0 inline-flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 active:scale-95 transition-all border border-slate-200/80 dark:border-zinc-800/80 disabled:opacity-50 disabled:pointer-events-none bg-transparent"
          >
            {isResetting ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#10B981]" />
            ) : (
              <RotateCcw className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>

      {telemetry ? (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_minmax(0,0.85fr)] gap-x-3 gap-y-1 sm:flex sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-1 text-[11px] sm:text-xs sm:order-2">
          {/* Saldo Bebas Pakai */}
          <div className="flex flex-col min-w-0">
            <span className="text-[9px] sm:text-[10px] uppercase font-extrabold tracking-wider text-slate-600 dark:text-slate-400 whitespace-normal break-words leading-tight sm:whitespace-nowrap">Saldo Bebas Pakai</span>
            <span className="font-extrabold font-mono tabular-nums text-slate-900 dark:text-white whitespace-normal break-words leading-tight">{formatCurrency(telemetry.operational_free_cash)}</span>
          </div>

          {/* Batas Aman Harian + Health Badge */}
          <div className="flex flex-col min-w-0">
            <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 min-w-0">
              <span className="text-[9px] sm:text-[10px] uppercase font-extrabold tracking-wider text-slate-600 dark:text-slate-400 whitespace-normal break-words leading-tight sm:whitespace-nowrap">Batas Aman Harian</span>
              <span
                className={`inline-flex items-center px-1 sm:px-1.5 py-0.5 rounded-md text-[8px] sm:text-[10px] font-extrabold border shrink-0 ${
                  HEALTH_BADGE_STYLES[telemetry.health_status] || HEALTH_BADGE_STYLES.HEALTHY
                }`}
              >
                {HEALTH_STATUS_LABELS[telemetry.health_status] || telemetry.health_status}
              </span>
            </div>
            <span className="font-extrabold font-mono tabular-nums text-slate-900 dark:text-white whitespace-normal break-words leading-tight">
              {formatCurrency(telemetry.daily_safe_runway)} <span className="text-slate-600 dark:text-slate-400 font-medium font-sans">/ hari</span>
            </span>
          </div>

          {/* Sisa Siklus */}
          <div className="flex flex-col min-w-0">
            <span className="text-[9px] sm:text-[10px] uppercase font-extrabold tracking-wider text-slate-600 dark:text-slate-400 whitespace-normal break-words leading-tight sm:whitespace-nowrap">Sisa Siklus</span>
            <span className="font-extrabold font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-normal break-words leading-tight">{telemetry.days_remaining} hari tersisa</span>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-400 sm:order-2">
          <div className="w-2 h-2 rounded-full bg-teal-500 animate-pulse" />
          <span>Memuat data telemetri...</span>
        </div>
      )}
    </header>
  );
};