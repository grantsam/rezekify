import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatRelativeUpdatedAt } from '../utils/formatters';

interface RefreshStatusProps {
  lastUpdatedAt: number | null;
  isRefreshing?: boolean;
  onRefresh: () => void;
}

/**
 * Data-freshness affordance for the dashboard header: a relative
 * "Diperbarui X lalu" label plus a manual refresh button.
 */
export const RefreshStatus: React.FC<RefreshStatusProps> = ({
  lastUpdatedAt,
  isRefreshing = false,
  onRefresh,
}) => {
  // Re-render every 30s so the relative label stays current without new fetches
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const relative = formatRelativeUpdatedAt(lastUpdatedAt);

  return (
    <div className="flex items-center gap-1">
      {relative && (
        <span
          className="hidden sm:inline text-[11px] text-slate-600 dark:text-zinc-400 font-medium whitespace-nowrap"
          aria-live="polite"
        >
          Diperbarui {relative}
        </span>
      )}
      <button
        type="button"
        onClick={onRefresh}
        disabled={isRefreshing}
        aria-label="Muat ulang data ringkasan"
        title="Muat ulang data ringkasan"
        className="flex items-center justify-center w-[38px] h-[38px] rounded-xl text-slate-600 dark:text-zinc-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
      </button>
    </div>
  );
};
