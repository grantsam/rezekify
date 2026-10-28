import React, { useCallback, useEffect, useState } from 'react';
import { Button, Card, CardBody } from '@heroui/react';
import { BarChart3, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { apiFetch } from '../services/apiClient';
import { CashflowSummaryResponse } from '../types/api';
import { formatRupiah } from '../utils/formatters';

interface CycleSummaryBandProps {
  refreshTrigger?: number;
  onOpenCashflowTab?: () => void;
}

const STATUS_CONFIG = {
  HEALTHY: { label: 'Aman', dotClass: 'bg-emerald-500', textClass: 'text-emerald-600 dark:text-emerald-400' },
  WARNING: { label: 'Waspada', dotClass: 'bg-amber-500', textClass: 'text-amber-600 dark:text-amber-400' },
  CRITICAL: { label: 'Kritis', dotClass: 'bg-rose-500', textClass: 'text-rose-600 dark:text-rose-400' },
} as const;

function formatCycleRange(startIso: string, endIso: string): string {
  try {
    const fmt = (iso: string) =>
      new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
    return `${fmt(startIso)} – ${fmt(endIso)}`;
  } catch {
    return '';
  }
}

/**
 * Slim cycle-context band above the KPI bento: income vs expense vs net for the
 * running financial cycle. Data comes from the existing cashflow-summary endpoint.
 */
export const CycleSummaryBand: React.FC<CycleSummaryBandProps> = ({
  refreshTrigger = 0,
  onOpenCashflowTab,
}) => {
  const [data, setData] = useState<CashflowSummaryResponse | null>(null);

  const fetchSummary = useCallback(async () => {
    try {
      const res = await apiFetch<CashflowSummaryResponse>('/analytics/cashflow-summary');
      if (res && res.period === 'cashflow') {
        setData(res);
      }
    } catch {
      // The band is supplementary context; keep the last good data on failures.
    }
  }, []);

  useEffect(() => {
    fetchSummary();
  }, [fetchSummary, refreshTrigger]);

  if (!data) {
    return (
      <Card
        data-testid="cycle-summary-band-skeleton"
        className="bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5 text-left animate-pulse min-h-[76px]"
      >
        <CardBody className="p-4 sm:p-5">
          <div className="flex flex-col lg:flex-row lg:items-center gap-4">
            <div className="flex-1 grid grid-cols-3 gap-3 sm:gap-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="space-y-1.5">
                  <div className="h-2.5 w-16 bg-slate-200 dark:bg-zinc-800 rounded-md" />
                  <div className="h-5 w-24 bg-slate-200 dark:bg-zinc-800 rounded-lg" />
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between lg:justify-end gap-3 lg:pl-4 lg:border-l border-slate-200/60 dark:border-zinc-800/60">
              <div className="space-y-1.5">
                <div className="h-2.5 w-28 bg-slate-200 dark:bg-zinc-800 rounded-md" />
                <div className="h-2.5 w-20 bg-slate-200 dark:bg-zinc-800 rounded-md" />
              </div>
              <div className="h-9 w-20 bg-slate-200 dark:bg-zinc-800 rounded-xl" />
            </div>
          </div>
        </CardBody>
      </Card>
    );
  }

  const status = STATUS_CONFIG[data.status] ?? STATUS_CONFIG.HEALTHY;
  const netPositive = data.net_cashflow >= 0;
  const cycleRange = formatCycleRange(data.cycle_start_date, data.cycle_end_date);

  return (
    <Card
      data-testid="cycle-summary-band"
      className="bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5 text-left"
    >
      <CardBody className="p-4 sm:p-5">
        <div className="flex flex-col lg:flex-row lg:items-center gap-4">
          {/* Headline: three cycle stats */}
          <div className="flex-1 grid grid-cols-3 gap-3 sm:gap-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-zinc-500 flex items-center gap-1">
                <TrendingUp className="w-3 h-3 text-emerald-500" /> Pemasukan
              </p>
              <p className="text-sm sm:text-base font-mono font-black text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5 truncate">
                +{formatRupiah(data.total_income)}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-zinc-500 flex items-center gap-1">
                <TrendingDown className="w-3 h-3 text-rose-500" /> Pengeluaran
              </p>
              <p className="text-sm sm:text-base font-mono font-black text-rose-600 dark:text-rose-400 tabular-nums mt-0.5 truncate">
                -{formatRupiah(data.total_expense)}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-zinc-500 flex items-center gap-1">
                <Wallet className="w-3.5 h-3.5 text-emerald-500" /> Selisih
              </p>
              <p
                className={`text-sm sm:text-base font-mono font-black tabular-nums mt-0.5 truncate ${
                  netPositive ? 'text-slate-900 dark:text-white' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {netPositive ? '+' : ''}
                {formatRupiah(data.net_cashflow)}
              </p>
            </div>
          </div>

          {/* Meta: cycle range, status, jump-to-cashflow */}
          <div className="flex items-center justify-between lg:justify-end gap-3 lg:pl-4 lg:border-l border-slate-200/60 dark:border-zinc-800/60">
            <div className="text-left lg:text-right">
              <p className="text-[10px] font-bold text-slate-400 dark:text-zinc-500 flex items-center gap-1.5 lg:justify-end">
                <span className={`w-1.5 h-1.5 rounded-full ${status.dotClass}`} />
                Siklus {cycleRange && `(${cycleRange})`} · <span className={status.textClass}>{status.label}</span>
              </p>
              <p className="text-[10px] text-slate-400 dark:text-zinc-500 mt-0.5">
                Rasio tabungan {data.savings_rate}%
              </p>
            </div>
            {onOpenCashflowTab && (
              <Button
                size="sm"
                variant="light"
                onPress={onOpenCashflowTab}
                endContent={<BarChart3 className="w-3.5 h-3.5" />}
                className="shrink-0 min-h-[38px] rounded-xl text-xs font-bold bg-slate-100 dark:bg-zinc-900/70 text-slate-700 dark:text-zinc-200 hover:text-teal-500 active:scale-[0.97] transition-all cursor-pointer"
              >
                Arus Kas
              </Button>
            )}
          </div>
        </div>
      </CardBody>
    </Card>
  );
};
