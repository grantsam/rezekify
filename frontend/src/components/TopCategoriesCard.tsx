import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardBody } from '@heroui/react';
import { PieChart } from 'lucide-react';
import { apiFetch } from '../services/apiClient';
import { MonthlySpendingResponse } from '../types/api';
import { formatRupiah } from '../utils/formatters';

interface TopCategoriesCardProps {
  refreshTrigger?: number;
}

const BUDGET_STATUS_CONFIG = {
  OVER_BUDGET: { label: 'Lewat', chipClass: 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30' },
  WARNING: { label: 'Waspada', chipClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30' },
  HEALTHY: { label: 'Aman', chipClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30' },
} as const;

/**
 * Compact top-spending categories for the running cycle with budget usage bars.
 * Renders nothing while there is no data yet, so the overview stays uncluttered.
 */
export const TopCategoriesCard: React.FC<TopCategoriesCardProps> = ({ refreshTrigger = 0 }) => {
  const [data, setData] = useState<MonthlySpendingResponse | null>(null);

  const fetchMonthly = useCallback(async () => {
    try {
      const res = await apiFetch<MonthlySpendingResponse>(
        '/analytics/spending-breakdown?period=monthly'
      );
      if (res && res.period === 'monthly') {
        setData(res);
      }
    } catch {
      // Supplementary card; keep last good data on failure.
    }
  }, []);

  useEffect(() => {
    fetchMonthly();
  }, [fetchMonthly, refreshTrigger]);

  if (!data) return null;

  const topItems = data.items.slice(0, 3);

  return (
    <Card
      data-testid="top-categories-card"
      className="w-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5 text-left"
    >
      <CardBody className="p-5 sm:p-6 space-y-3">
        <div className="flex items-center justify-between pb-2 border-b border-slate-200/60 dark:border-zinc-800/80">
          <div className="flex items-center gap-2">
            <PieChart className="w-4 h-4 text-emerald-500" />
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Kategori Teratas</h3>
          </div>
          {data.items.length > 0 && (
            <span className="text-[10px] font-bold text-slate-400 dark:text-zinc-500 font-mono tabular-nums">
              Total {formatRupiah(data.total_spent)} · {data.items.length} kategori
            </span>
          )}
        </div>

        {data.items.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500 dark:text-zinc-400 font-medium">
            Belum ada pengeluaran tercatat pada periode ini.
          </p>
        ) : topItems.map((item) => {
          const pct = Math.min(100, Math.max(0, Math.round(item.budget_spent_pct ?? 0)));
          const budgetStatus =
            item.budget_status && item.budget_status in BUDGET_STATUS_CONFIG
              ? BUDGET_STATUS_CONFIG[item.budget_status]
              : null;
          return (
            <div key={item.category_id ?? item.category_name} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/10"
                    style={{ backgroundColor: item.color || '#71717a' }}
                  />
                  <span className="font-bold text-slate-800 dark:text-zinc-200 truncate">
                    {item.category_name}
                  </span>
                  {budgetStatus && (
                    <span
                      className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded border ${budgetStatus.chipClass}`}
                    >
                      {budgetStatus.label}
                    </span>
                  )}
                </div>
                <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white shrink-0">
                  {formatRupiah(item.amount)}
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`Anggaran ${item.category_name}: ${pct}% terpakai`}
                className="h-1.5 w-full bg-slate-200 dark:bg-zinc-800 rounded-full overflow-hidden"
              >
                <div
                  className={`h-full rounded-full transition-all duration-500 ease-out ${
                    item.budget_status === 'OVER_BUDGET'
                      ? 'bg-rose-500'
                      : item.budget_status === 'WARNING'
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
                  }`}
                  style={{ width: `${item.budget_limit ? pct : Math.min(100, Math.round(item.percentage))}%` }}
                />
              </div>
              {item.budget_limit ? (
                <p className="text-[10px] text-slate-400 dark:text-zinc-500 font-medium font-mono tabular-nums">
                  Anggaran {formatRupiah(item.budget_limit)} · {pct}% terpakai
                </p>
              ) : (
                <p className="text-[10px] text-slate-400 dark:text-zinc-500 font-medium">
                  {item.percentage}% dari pengeluaran siklus
                </p>
              )}
            </div>
          );
        })}
      </CardBody>
    </Card>
  );
};
