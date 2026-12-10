import React, { useState, useLayoutEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Card, CardBody } from '@heroui/react';
import { LayoutGroup, motion } from 'framer-motion';
import { BarChart3, CheckCircle2, AlertTriangle, TrendingUp, TrendingDown, Target, ArrowDownUp } from 'lucide-react';
import { apiFetch, getAuthToken } from '../services/apiClient';
import { useAuth } from '../context/AuthContext';
import { formatRupiah } from '../utils/formatters';
import { PILL_SPRING } from '../utils/motion';
import { normalizeApiError } from '../utils/errorMessages';
import { SpendingBreakdownResponse, DailySpendingResponse, MonthlySpendingResponse, CashflowSummaryResponse } from '../types/api';

interface Props {
  refreshTrigger?: number;
}

export const PALETTE = ['#06B6D4', '#3B82F6', '#8B5CF6', '#EC4899', '#F97316', '#14B8A6', '#D946EF'];
export const CIRCUMFERENCE = 2 * Math.PI * 60; // radius 60 ≈ 376.991

export function resolveCategoryColor(color: string | null | undefined, index: number): string {
  if (!color || color.toLowerCase() === '#71717a' || color.toLowerCase() === '#64748b') {
    return PALETTE[index % PALETTE.length];
  }
  return color;
}

function formatCompactRupiah(amount: number): string {
  if (amount >= 1_000_000_000) {
    return `Rp ${(amount / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (amount >= 1_000_000) {
    return `Rp ${(amount / 1_000_000).toFixed(1).replace(/\.0$/, '')}jt`;
  }
  if (amount >= 1_000) {
    return `Rp ${Math.round(amount / 1_000)}rb`;
  }
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

export const ExpenseCharts: React.FC<Props> = ({ refreshTrigger = 0 }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  // ponytail: url period toggle; upgrade to custom date ranges if datepicker filter is added.
  const rawPeriod = searchParams.get('period');
  const period: 'daily' | 'monthly' | 'cashflow' =
    rawPeriod === 'monthly' ? 'monthly' : rawPeriod === 'cashflow' ? 'cashflow' : 'daily';

  const handlePeriodChange = (newPeriod: 'daily' | 'monthly' | 'cashflow') => {
    if (newPeriod === period) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (newPeriod === 'daily') {
        next.delete('period');
      } else {
        next.set('period', newPeriod);
      }
      return next;
    }, { replace: true });
  };

  const [data, setData] = useState<SpendingBreakdownResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredDayIndex, setHoveredDayIndex] = useState<number | null>(null);
  const [hoveredCategoryIndex, setHoveredCategoryIndex] = useState<number | null>(null);

  const { user, token, isAuthenticated } = useAuth();
  const [retry, setRetry] = useState(0);

  useLayoutEffect(() => {
    setData(null);
    setError(null);
    setHoveredDayIndex(null);
    setHoveredCategoryIndex(null);
  }, [user, token, isAuthenticated, period]);

  useLayoutEffect(() => {
    let active = true;
    const isCurrent = () => active && Boolean(getAuthToken());
    if (!user || !token || !isAuthenticated || !getAuthToken()) return;
    setIsLoading(true);
    setError(null);
    void (async () => {
      try {
        const res = await apiFetch<SpendingBreakdownResponse>('/analytics/spending-breakdown?period=' + period);
        if (isCurrent() && res?.period === period) setData(res);
      } catch (err: unknown) {
        if (isCurrent()) {
          setError(
            normalizeApiError(
              err,
              'Analitik pengeluaran belum dapat dimuat karena gangguan koneksi atau layanan. Periksa jaringan Anda lalu coba lagi.'
            )
          );
        }
      } finally {
        if (isCurrent()) setIsLoading(false);
      }
    })();
    return () => { active = false; };
  }, [user, token, isAuthenticated, period, refreshTrigger, retry]);

  const dailyData = data?.period === 'daily' ? (data as DailySpendingResponse) : null;
  const monthlyData = data?.period === 'monthly' ? (data as MonthlySpendingResponse) : null;
  const cashflowData = data?.period === 'cashflow' ? (data as CashflowSummaryResponse) : null;

  const maxDailyAmount = dailyData?.items.reduce(
    (max, item) => Math.max(max, item.amount, item.safe_runway_threshold, dailyData.daily_safe_runway || 0),
    1
  ) || 1;

  const threshold = dailyData?.daily_safe_runway || 0;
  // Coordinate space: viewBox="0 0 560 160", y bounds 20 to 140 (height 120)
  const yThreshold = Math.max(20, Math.min(140, 140 - (threshold / maxDailyAmount) * 120));

  const hasExpenses = period === 'daily'
    ? dailyData?.items.some((i) => i.amount > 0)
    : period === 'monthly'
    ? (monthlyData?.items && monthlyData.items.length > 0)
    : Boolean(cashflowData);

  // ponytail: fixed 7-point cubic bezier curve; upgrade to d3-shape if points become dynamic or exceed 30.
  const { curvePath, areaPath, points } = useMemo(() => {
    if (!dailyData || dailyData.items.length === 0) {
      return { curvePath: '', areaPath: '', points: [] };
    }
    const count = dailyData.items.length;
    const startX = 60;
    const endX = 540;
    const stepX = count > 1 ? (endX - startX) / (count - 1) : 0;

    const pts = dailyData.items.map((item, idx) => {
      const x = count > 1 ? startX + idx * stepX : (startX + endX) / 2;
      const y = 140 - (Math.max(0, item.amount) / maxDailyAmount) * 120;
      return {
        x: Number.isFinite(x) ? x : startX,
        y: Number.isFinite(y) ? y : 140,
      };
    });

    if (pts.length === 1) {
      const p = pts[0];
      const cPath = `M ${p.x - 10} ${p.y} L ${p.x + 10} ${p.y}`;
      const aPath = `M ${p.x - 10} ${p.y} L ${p.x + 10} ${p.y} L ${p.x + 10} 140 L ${p.x - 10} 140 Z`;
      return { curvePath: cPath, areaPath: aPath, points: pts };
    }

    let cPath = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const dx = (curr.x - prev.x) / 2;
      cPath += ` C ${prev.x + dx} ${prev.y}, ${curr.x - dx} ${curr.y}, ${curr.x} ${curr.y}`;
    }

    const aPath = `${cPath} L ${pts[pts.length - 1].x} 140 L ${pts[0].x} 140 Z`;
    return { curvePath: cPath, areaPath: aPath, points: pts };
  }, [dailyData, maxDailyAmount]);

  return (
    <Card
      data-testid="expense-charts-card"
      className="min-h-[380px] flex flex-col justify-between bg-white/85 dark:bg-[#141417] backdrop-blur-xl border border-slate-200/80 dark:border-zinc-800/80 rounded-2xl shadow-lg shadow-black/5 text-slate-900 dark:text-white select-none text-left"
    >
      <CardBody className="p-5 sm:p-6 flex flex-col justify-between flex-1">
        <div>
          <div className="mb-6 space-y-2">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-2xl bg-teal-500/10 border border-teal-500/30 text-teal-600 dark:text-teal-400 shadow-xs">
                  <BarChart3 className="w-5 h-5" />
                </div>
                <h3 className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-white">Analitik Pengeluaran Terarah</h3>
              </div>
              <LayoutGroup id="expense-chart-period-tabs">
                <div
                  role="tablist"
                  aria-label="Pilih rentang waktu analitik"
                  className="relative flex items-center bg-slate-100 dark:bg-zinc-900/60 p-1 rounded-2xl text-xs border border-slate-200/80 dark:border-zinc-800/80 shrink-0 select-none overflow-hidden"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={period === 'daily'}
                    onClick={() => handlePeriodChange('daily')}
                    className={`relative min-h-[38px] px-3.5 py-1.5 rounded-xl font-extrabold transition-colors duration-200 text-xs flex-1 text-center cursor-pointer ${
                      period === 'daily'
                        ? 'text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-teal-600'
                    }`}
                  >
                    {period === 'daily' && (
                      <motion.div
                        layoutId="expense-chart-period-pill"
                        transition={PILL_SPRING}
                        className="absolute inset-0 rounded-xl bg-teal-600 shadow-md shadow-teal-950/20 pointer-events-none"
                      />
                    )}
                    <span className="relative z-10">Harian</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={period === 'monthly'}
                    onClick={() => handlePeriodChange('monthly')}
                    className={`relative min-h-[38px] px-3.5 py-1.5 rounded-xl font-extrabold transition-colors duration-200 text-xs flex-1 text-center cursor-pointer ${
                      period === 'monthly'
                        ? 'text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-teal-600'
                    }`}
                  >
                    {period === 'monthly' && (
                      <motion.div
                        layoutId="expense-chart-period-pill"
                        transition={PILL_SPRING}
                        className="absolute inset-0 rounded-xl bg-teal-600 shadow-md shadow-teal-950/20 pointer-events-none"
                      />
                    )}
                    <span className="relative z-10">Bulanan</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={period === 'cashflow'}
                    onClick={() => handlePeriodChange('cashflow')}
                    className={`relative min-h-[38px] px-3.5 py-1.5 text-xs font-extrabold rounded-xl transition-colors duration-200 flex-1 text-center flex items-center justify-center cursor-pointer ${
                      period === 'cashflow'
                        ? 'text-white'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-teal-600'
                    }`}
                  >
                    {period === 'cashflow' && (
                      <motion.div
                        layoutId="expense-chart-period-pill"
                        transition={PILL_SPRING}
                        className="absolute inset-0 rounded-xl bg-teal-600 shadow-md shadow-teal-950/20 pointer-events-none"
                      />
                    )}
                    <span className="relative z-10 inline-flex items-center justify-center gap-1">
                      <ArrowDownUp className="w-3 h-3 shrink-0" />
                      <span>Arus Kas</span>
                    </span>
                  </button>
                </div>
              </LayoutGroup>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-h-[28px]">
              <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium truncate">
                {period === 'daily'
                  ? 'Tren belanja 7 hari terakhir vs Batas Aman Harian'
                  : period === 'cashflow'
                  ? 'Perbandingan pemasukan vs pengeluaran dan rasio tabungan siklus berjalan'
                  : 'Distribusi pengeluaran per kategori pada siklus berjalan'}
              </p>
              {period === 'daily' && threshold > 0 && (
                <div
                  data-testid="safe-runway-header-badge"
                  className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs font-mono font-extrabold shadow-xs select-none tabular-nums shrink-0"
                >
                  <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                  <span>Batas Aman Harian: Rp {Number(threshold).toLocaleString('id-ID')}/hari</span>
                </div>
              )}
            </div>
          </div>

          {error && (
            <div role="alert" className="p-4 mb-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-sm">
              <p className="font-bold">Gagal Memuat Analitik</p>
              <p>{error}</p>
              {data && <p>Menampilkan data terakhir yang berhasil dimuat.</p>}
              <Button size="sm" variant="light" onPress={() => setRetry((value) => value + 1)} isDisabled={isLoading} className="min-h-[38px] text-rose-700 dark:text-rose-300">
                Coba lagi
              </Button>
            </div>
          )}
          {!data && !error ? (
            <div
              data-testid="expense-charts-skeleton"
              role="status"
              aria-label="Memuat analitik pengeluaran"
              aria-busy="true"
              className="h-56 flex flex-col justify-between animate-pulse"
            >
              <div className="h-40 flex items-end justify-between gap-2 sm:gap-3">
                {[45, 65, 25, 90, 50, 20, 75].map((heightPct, idx) => (
                  <div key={idx} className="flex-1 bg-slate-100 dark:bg-zinc-900 rounded-t-xl h-full flex items-end overflow-hidden">
                    <div
                      className="w-full bg-slate-200 dark:bg-zinc-800 rounded-t-lg"
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                ))}
              </div>
              <div className="flex justify-between gap-2 sm:gap-3 pt-2 border-b border-slate-200/80 dark:border-zinc-800/80 pb-2">
                {[...Array(7)].map((_, idx) => (
                  <div key={idx} className="flex-1 flex justify-center">
                    <div className="h-3 w-6 bg-slate-200 dark:bg-zinc-900 rounded-md" />
                  </div>
                ))}
              </div>
            </div>
          ) : !data ? null : !hasExpenses ? (
            <div className="h-56 flex flex-col items-center justify-center text-center p-4 border border-dashed border-slate-300 dark:border-zinc-800/80 rounded-2xl">
              <BarChart3 className="w-8 h-8 text-slate-600 dark:text-slate-500 mb-2 opacity-70" />
              <p className="font-extrabold text-xs text-slate-800 dark:text-slate-200">Belum Ada Pengeluaran Tercatat</p>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 max-w-xs mt-0.5 font-medium">
                Unggah struk atau ketik transaksi di kolom catat cepat di atas untuk melihat analitik langsung.
              </p>
            </div>
          ) : period === 'daily' && dailyData ? (
            <div
              role="region"
              aria-label="Grafik pengeluaran 7 hari terakhir vs Batas Aman Harian"
              className="space-y-3 min-h-[224px] flex flex-col justify-between"
            >
              {/* Screen-reader accessible transcript */}
              <div className="sr-only">
                {dailyData.items.map((item) => {
                  const isOver = item.amount > item.safe_runway_threshold;
                  const diffOver = item.amount - item.safe_runway_threshold;
                  return (
                    <span key={item.date}>
                      {item.day_label}, {item.date}: Rp {item.amount.toLocaleString('id-ID')}{' '}
                      {isOver ? `Melebihi Batas (+Rp ${diffOver.toLocaleString('id-ID')})` : 'Sesuai Batas'}
                    </span>
                  );
                })}
              </div>

              {/* Chart SVG Canvas */}
              <div className="relative w-full overflow-hidden">
                {/* Safe Runway Threshold Baseline */}
                {threshold > 0 && (
                  <div
                    data-testid="safe-runway-baseline-divider"
                    aria-hidden="true"
                    className="absolute left-[60px] right-[20px] pointer-events-none z-10 border-t-2 border-dashed border-amber-500/50"
                    style={{ top: `${(yThreshold / 160) * 100}%` }}
                  />
                )}

                <svg
                  viewBox="0 0 560 160"
                  className="w-full h-40 overflow-visible"
                  preserveAspectRatio="none"
                >
                  <defs>
                    <linearGradient id="dailyAreaGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10B981" stopOpacity="0.35" />
                      <stop offset="100%" stopColor="#10B981" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>

                  {/* 3 Horizontal Y-axis Gridlines */}
                  <line x1="60" y1="140" x2="540" y2="140" stroke="currentColor" strokeDasharray="4 4" className="text-slate-200 dark:text-zinc-800" strokeWidth="1" />
                  <line x1="60" y1="80" x2="540" y2="80" stroke="currentColor" strokeDasharray="4 4" className="text-slate-200 dark:text-zinc-800" strokeWidth="1" />
                  <line x1="60" y1="20" x2="540" y2="20" stroke="currentColor" strokeDasharray="4 4" className="text-slate-200 dark:text-zinc-800" strokeWidth="1" />

                  {/* Y-axis Ticks */}
                  <text x="52" y="140" textAnchor="end" dominantBaseline="middle" className="text-[10px] font-mono fill-slate-600 dark:fill-zinc-400 font-semibold select-none">
                    Rp 0
                  </text>
                  <text x="52" y="80" textAnchor="end" dominantBaseline="middle" className="text-[10px] font-mono fill-slate-600 dark:fill-zinc-400 font-semibold select-none">
                    Rp {Math.round(maxDailyAmount / 2).toLocaleString('id-ID')}
                  </text>
                  <text x="52" y="20" textAnchor="end" dominantBaseline="middle" className="text-[10px] font-mono fill-slate-600 dark:fill-zinc-400 font-semibold select-none">
                    Rp {Math.round(maxDailyAmount).toLocaleString('id-ID')}
                  </text>

                  {/* Curved Area Wave */}
                  {areaPath && <path d={areaPath} fill="url(#dailyAreaGradient)" />}

                  {/* Smooth Emerald Curve Stroke */}
                  {curvePath && (
                    <path
                      d={curvePath}
                      fill="none"
                      stroke="#10B981"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}

                  {/* Data Points and Hover Hitboxes */}
                  {points.map((pt, idx) => {
                    const item = dailyData.items[idx];
                    const isOver = item.amount > item.safe_runway_threshold;
                    const isHovered = hoveredDayIndex === idx;

                    return (
                      <g key={item.date}>
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={isHovered ? 5.5 : 3.5}
                          fill={isOver ? '#F43F5E' : '#10B981'}
                          stroke="#FFFFFF"
                          strokeWidth={isHovered ? 2 : 1.5}
                          className="transition-all duration-200"
                        />
                        <circle
                          data-testid={`chart-node-${idx}`}
                          cx={pt.x}
                          cy={pt.y}
                          r={24}
                          fill="transparent"
                          className="cursor-pointer focus:outline-none"
                          tabIndex={0}
                          aria-label={`${item.day_label}, ${item.date}: Rp ${item.amount.toLocaleString('id-ID')} (${isOver ? 'Melebihi Batas' : 'Sesuai Batas'})`}
                          onMouseEnter={() => setHoveredDayIndex(idx)}
                          onMouseLeave={() => setHoveredDayIndex(null)}
                          onFocus={() => setHoveredDayIndex(idx)}
                          onBlur={() => setHoveredDayIndex(null)}
                        />
                      </g>
                    );
                  })}

                  {/* Illuminated Beacon Dot */}
                  {hoveredDayIndex !== null && points[hoveredDayIndex] && (() => {
                    const pt = points[hoveredDayIndex];
                    const item = dailyData.items[hoveredDayIndex];
                    const isOver = item.amount > item.safe_runway_threshold;
                    return (
                      <g data-testid="living-chart-beacon" pointerEvents="none">
                        <line x1={pt.x} y1="20" x2={pt.x} y2="140" stroke="currentColor" strokeDasharray="3 3" className="text-emerald-500/40" strokeWidth="1" />
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={14}
                          className="animate-ping motion-reduce:animate-none fill-emerald-400/30"
                          style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
                        />
                        <circle cx={pt.x} cy={pt.y} r={9} fill={isOver ? '#F43F5E' : '#10B981'} fillOpacity={0.25} />
                        <circle cx={pt.x} cy={pt.y} r={5} fill={isOver ? '#F43F5E' : '#10B981'} stroke="#FFFFFF" strokeWidth={2} />
                      </g>
                    );
                  })()}
                </svg>

                {/* Floating Interactive Tooltip */}
                {hoveredDayIndex !== null && points[hoveredDayIndex] && (() => {
                  const pt = points[hoveredDayIndex];
                  const item = dailyData.items[hoveredDayIndex];
                  const isOver = item.amount > item.safe_runway_threshold;
                  const diffOver = item.amount - item.safe_runway_threshold;
                  const leftPct = (pt.x / 560) * 100;

                  return (
                    <div
                      className="absolute z-20 pointer-events-none -translate-x-1/2 bg-slate-900/95 dark:bg-[#141417]/95 border border-slate-700 dark:border-zinc-800/80 rounded-xl px-3 py-2 shadow-2xl backdrop-blur-xl text-center min-w-[140px] transition-all duration-150 motion-reduce:transition-none"
                      style={{
                        left: `${leftPct}%`,
                        top: pt.y > 60 ? `${(pt.y / 160) * 100 - 45}%` : `${(pt.y / 160) * 100 + 15}%`,
                      }}
                    >
                      <p className="text-[11px] font-bold text-slate-400">
                        {item.day_label} · {item.date}
                      </p>
                      <p className="text-xs font-extrabold text-white tabular-nums font-mono my-0.5">
                        Rp {item.amount.toLocaleString('id-ID')}
                      </p>
                      <span
                        className={`inline-block text-[10px] font-extrabold px-2 py-0.5 rounded-full mt-0.5 tabular-nums ${
                          isOver
                            ? 'text-rose-300 bg-rose-950/80 border border-rose-800/60'
                            : 'text-emerald-300 bg-emerald-950/80 border border-emerald-800/60'
                        }`}
                      >
                        {isOver
                          ? `Melebihi Batas (+Rp ${diffOver.toLocaleString('id-ID')})`
                          : 'Sesuai Batas'}
                      </span>
                    </div>
                  );
                })()}
              </div>

              {/* Day Labels Row */}
              <div className="flex justify-between pl-14 pr-4 pt-2 border-b border-slate-200/80 dark:border-zinc-800/80 pb-2">
                {dailyData.items.map((item, idx) => (
                  <button
                    key={item.date}
                    type="button"
                    onMouseEnter={() => setHoveredDayIndex(idx)}
                    onMouseLeave={() => setHoveredDayIndex(null)}
                    onFocus={() => setHoveredDayIndex(idx)}
                    onBlur={() => setHoveredDayIndex(null)}
                    onClick={() => setHoveredDayIndex(hoveredDayIndex === idx ? null : idx)}
                    className={`inline-flex items-center justify-center text-center text-[11px] font-bold cursor-pointer transition-colors min-h-[38px] px-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                      hoveredDayIndex === idx
                        ? 'text-emerald-600 dark:text-emerald-400 font-extrabold'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {item.day_label}
                  </button>
                ))}
              </div>
            </div>
          ) : period === 'monthly' && monthlyData ? (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center py-2 flex-1 min-h-[224px]">
              {/* Left Column: Segmented SVG Donut Ring */}
              <div className="md:col-span-5 flex items-center justify-center relative">
                <svg viewBox="0 0 160 160" className="w-40 h-40">
                  {/* Background Track Circle */}
                  <circle
                    cx="80"
                    cy="80"
                    r="60"
                    fill="transparent"
                    stroke="currentColor"
                    strokeWidth="14"
                    className="text-slate-100 dark:text-zinc-800/60"
                  />

                  {/* Category Arcs */}
                  {(() => {
                    let accumulatedOffset = 0;
                    const totalSpent = monthlyData.total_spent || monthlyData.items.reduce((acc, i) => acc + i.amount, 0) || 1;

                    return monthlyData.items.map((item, idx) => {
                      const itemPct = item.amount > 0 ? (item.amount / totalSpent) * 100 : item.percentage;
                      const arcLength = (itemPct / 100) * CIRCUMFERENCE;
                      const offset = accumulatedOffset;
                      accumulatedOffset += arcLength;
                      const isHovered = hoveredCategoryIndex === idx;

                      if (arcLength <= 0) return null;

                      return (
                        <circle
                          key={item.category_id || item.category_name}
                          cx="80"
                          cy="80"
                          r="60"
                          fill="transparent"
                          stroke={resolveCategoryColor(item.color, idx)}
                          strokeWidth={isHovered ? 18 : 14}
                          strokeDasharray={`${arcLength} ${CIRCUMFERENCE}`}
                          strokeDashoffset={-offset}
                          transform="rotate(-90 80 80)"
                          className="transition-all duration-200 ease-out cursor-pointer"
                          onMouseEnter={() => setHoveredCategoryIndex(idx)}
                          onMouseLeave={() => setHoveredCategoryIndex(null)}
                        />
                      );
                    });
                  })()}

                  {/* Donut Center Display */}
                  <text x="80" y="74" textAnchor="middle" className="text-[11px] font-bold fill-slate-600 dark:fill-zinc-400 select-none">
                    Total
                  </text>
                  <text x="80" y="94" textAnchor="middle" className="text-sm font-extrabold font-mono fill-slate-900 dark:fill-white tabular-nums select-none">
                    {formatCompactRupiah(monthlyData.total_spent)}
                  </text>
                </svg>
              </div>

              {/* Right Column: Category Breakdown List */}
              <div className="md:col-span-7 flex flex-col justify-center space-y-2.5">
                {monthlyData.items.map((item, idx) => {
                  const isHovered = hoveredCategoryIndex === idx;
                  const itemColor = resolveCategoryColor(item.color, idx);
                  const hasBudget = Boolean(item.budget_limit && item.budget_limit > 0);
                  const diff = hasBudget && item.budget_limit ? item.budget_limit - item.amount : 0;
                  const status =
                    item.budget_status ||
                    (diff < 0
                      ? 'OVER_BUDGET'
                      : item.budget_limit && item.amount >= item.budget_limit * 0.8
                      ? 'WARNING'
                      : 'HEALTHY');

                  const budgetFillColor =
                    status === 'OVER_BUDGET'
                      ? 'bg-rose-500'
                      : status === 'WARNING'
                      ? 'bg-amber-500'
                      : 'bg-emerald-500';

                  return (
                    <button
                      key={item.category_id || item.category_name}
                      type="button"
                      onMouseEnter={() => setHoveredCategoryIndex(idx)}
                      onMouseLeave={() => setHoveredCategoryIndex(null)}
                      onFocus={() => setHoveredCategoryIndex(idx)}
                      onBlur={() => setHoveredCategoryIndex(null)}
                      onClick={() => setHoveredCategoryIndex(hoveredCategoryIndex === idx ? null : idx)}
                      className={`w-full text-left p-2 rounded-xl transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                        isHovered
                          ? 'bg-slate-100/90 dark:bg-zinc-800/80 shadow-xs'
                          : 'hover:bg-slate-50 dark:hover:bg-zinc-900/50'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs gap-2 mb-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: itemColor }}
                          />
                          <span className="text-slate-800 dark:text-slate-200 font-extrabold truncate">
                            {item.category_name}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 font-mono tabular-nums shrink-0 ml-2">
                          <span className="text-slate-600 dark:text-zinc-400 font-bold text-[11px]">
                            {item.percentage}%
                          </span>
                          <span className="text-slate-800 dark:text-slate-200 font-extrabold">
                            Rp {item.amount.toLocaleString('id-ID')}
                            {hasBudget && item.budget_limit && (
                              <span className="text-slate-600 dark:text-zinc-400 font-normal">
                                {' '}/ Rp {item.budget_limit.toLocaleString('id-ID')}
                              </span>
                            )}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        {hasBudget ? (
                          status === 'OVER_BUDGET' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20">
                              <TrendingUp className="w-3 h-3 text-rose-500 shrink-0" />
                              <span>Lewat {formatRupiah(Math.abs(diff))}</span>
                            </span>
                          ) : status === 'WARNING' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
                              <AlertTriangle className="w-3 h-3 text-amber-500 shrink-0" />
                              <span>Sisa {formatRupiah(diff)}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                              <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                              <span>Sisa {formatRupiah(diff)}</span>
                            </span>
                          )
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 border border-slate-200 dark:border-zinc-700/60">
                            <Target className="w-3 h-3 shrink-0" />
                            <span>Tanpa batas anggaran</span>
                          </span>
                        )}
                        {hasBudget && item.budget_spent_pct != null && (
                          <span className="text-[10px] font-mono text-slate-600 dark:text-zinc-400 font-semibold">
                            {Math.round(item.budget_spent_pct)}% terpakai
                          </span>
                        )}
                      </div>
                      {hasBudget ? (
                        <div
                          role="progressbar"
                          aria-label={`Anggaran ${item.category_name}: ${Math.round(item.budget_spent_pct || 0)}%`}
                          aria-valuenow={Math.min(100, item.budget_spent_pct || 0)}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          className="w-full h-1.5 bg-slate-100 dark:bg-zinc-800 rounded-full overflow-hidden mt-1.5"
                        >
                          <div
                            data-testid={`budget-progress-fill-${item.category_id || item.category_name}`}
                            className={`h-full rounded-full transition-all duration-200 ${budgetFillColor}`}
                            style={{
                              width: `${Math.min(100, item.budget_spent_pct || 0)}%`,
                            }}
                          />
                        </div>
                      ) : (
                        <div
                          role="progressbar"
                          aria-label={`${item.category_name}: ${item.percentage}%`}
                          aria-valuenow={item.percentage}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          className="w-full h-1.5 bg-slate-100 dark:bg-zinc-900 rounded-full overflow-hidden"
                        >
                          <div
                            className="h-full rounded-full transition-all duration-200"
                            style={{
                              width: `${item.percentage}%`,
                              backgroundColor: itemColor,
                            }}
                          />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : period === 'cashflow' && cashflowData ? (
            <div data-testid="cashflow-canvas-container" className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center py-0 flex-1 min-h-[224px]">
              {/* Left Column (md:col-span-5): SVG Bi-Directional Donut Gauge */}
              <div className="md:col-span-5 flex items-center justify-center relative">
                {(() => {
                  const totalFlow = cashflowData.total_income + cashflowData.total_expense;
                  const incomeArc = totalFlow > 0 ? (cashflowData.total_income / totalFlow) * CIRCUMFERENCE : 0;
                  const expenseArc = totalFlow > 0 ? (cashflowData.total_expense / totalFlow) * CIRCUMFERENCE : 0;

                  return (
                    <svg viewBox="0 0 160 160" data-testid="cashflow-donut-gauge" className="w-40 h-40">
                      {/* Background track circle */}
                      <circle
                        cx="80"
                        cy="80"
                        r="60"
                        fill="transparent"
                        stroke="currentColor"
                        strokeWidth="14"
                        className="text-slate-100 dark:text-zinc-800/60"
                      />

                      {/* Income Arc (Emerald #10B981) */}
                      <circle
                        cx="80"
                        cy="80"
                        r="60"
                        fill="transparent"
                        stroke="#10B981"
                        strokeWidth="14"
                        strokeDasharray={`${incomeArc} ${CIRCUMFERENCE}`}
                        strokeDashoffset={0}
                        transform="rotate(-90 80 80)"
                        className="transition-all duration-200 ease-out"
                      />

                      {/* Expense Arc (Rose #F43F5E) */}
                      <circle
                        cx="80"
                        cy="80"
                        r="60"
                        fill="transparent"
                        stroke="#F43F5E"
                        strokeWidth="14"
                        strokeDasharray={`${expenseArc} ${CIRCUMFERENCE}`}
                        strokeDashoffset={-incomeArc}
                        transform="rotate(-90 80 80)"
                        className="transition-all duration-200 ease-out"
                      />

                      {/* Center Text */}
                      <text x="80" y="65" textAnchor="middle" className="text-[10px] font-bold fill-slate-600 dark:fill-zinc-400 select-none">
                        Rasio Tabungan
                      </text>
                      <text x="80" y="85" textAnchor="middle" data-testid="center-savings-rate" className="text-base font-black font-mono fill-slate-900 dark:fill-white tabular-nums select-none">
                        {cashflowData.savings_rate.toFixed(1)}%
                      </text>
                      <text
                        x="80"
                        y="102"
                        textAnchor="middle"
                        className={`text-[10px] font-extrabold select-none ${cashflowData.net_cashflow >= 0 ? 'fill-emerald-600 dark:fill-emerald-400' : 'fill-rose-600 dark:fill-rose-400'}`}
                      >
                        {cashflowData.net_cashflow >= 0 ? 'Surplus' : 'Defisit'}
                      </text>
                    </svg>
                  );
                })()}
              </div>

              {/* Right Column (md:col-span-7): Telemetry Cards */}
              <div className="md:col-span-7 flex flex-col justify-center space-y-2.5">
                {/* Telemetry Cards in 2-col layout */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900/50 border border-slate-200/80 dark:border-zinc-800/80">
                    <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-zinc-400 font-semibold mb-1">
                      <div className="p-1 rounded-md bg-emerald-500/10 text-emerald-500">
                        <TrendingUp className="w-3.5 h-3.5" />
                      </div>
                      <span>Pemasukan</span>
                    </div>
                    <p className="text-sm sm:text-base font-extrabold font-mono text-slate-900 dark:text-white tabular-nums">
                      Rp {cashflowData.total_income.toLocaleString('id-ID')}
                    </p>
                  </div>

                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900/50 border border-slate-200/80 dark:border-zinc-800/80">
                    <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-zinc-400 font-semibold mb-1">
                      <div className="p-1 rounded-md bg-rose-500/10 text-rose-500">
                        <TrendingDown className="w-3.5 h-3.5" />
                      </div>
                      <span>Pengeluaran</span>
                    </div>
                    <p className="text-sm sm:text-base font-extrabold font-mono text-slate-900 dark:text-white tabular-nums">
                      Rp {cashflowData.total_expense.toLocaleString('id-ID')}
                    </p>
                  </div>
                </div>

                {/* Net Cashflow row */}
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900/50 border border-slate-200/80 dark:border-zinc-800/80 flex items-center justify-between gap-2">
                  <div>
                    <span className="text-xs text-slate-600 dark:text-zinc-400 font-semibold block">Arus Kas Bersih</span>
                    <span className={`text-sm sm:text-base font-black font-mono tabular-nums ${
                      cashflowData.net_cashflow >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
                    }`}>
                      {cashflowData.net_cashflow < 0
                        ? `-Rp ${Math.abs(cashflowData.net_cashflow).toLocaleString('id-ID')}`
                        : `+Rp ${cashflowData.net_cashflow.toLocaleString('id-ID')}`}
                    </span>
                  </div>
                  <div>
                    {cashflowData.status === 'HEALTHY' ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                        <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                        <span>Sangat Sehat</span>
                      </span>
                    ) : cashflowData.status === 'WARNING' ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
                        <AlertTriangle className="w-3 h-3 text-amber-500 shrink-0" />
                        <span>Cukup Seimbang</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20">
                        <AlertTriangle className="w-3 h-3 text-rose-500 shrink-0" />
                        <span>Arus Kas Negatif</span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Savings Rate Progress Bar */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-600 dark:text-zinc-400 font-semibold">Rasio Tabungan</span>
                    <span className="text-slate-600 dark:text-zinc-400 font-medium text-[11px]">
                      Target Ideal: 20%
                    </span>
                  </div>
                  <div
                    data-testid="savings-rate-progress"
                    className="relative w-full h-2.5 bg-slate-100 dark:bg-zinc-800 rounded-full overflow-hidden"
                  >
                    {/* Benchmark target indicator at 20% */}
                    <div
                      className="absolute top-0 bottom-0 left-[20%] w-0.5 bg-slate-400 dark:bg-zinc-500 z-10"
                      title="Target Ideal: 20%"
                    />
                    {/* Fill clamped between 0 and 100% */}
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${
                        cashflowData.savings_rate >= 20
                          ? 'bg-emerald-500'
                          : cashflowData.savings_rate > 0
                          ? 'bg-amber-500'
                          : 'bg-rose-500'
                      }`}
                      style={{
                        width: `${Math.max(0, Math.min(100, cashflowData.savings_rate))}%`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Legend / Status Footer Row */}
        {period === 'daily' && dailyData && hasExpenses ? (
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 font-bold px-2 pt-3 min-h-[38px]">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Sesuai Batas
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> Melebihi Batas
            </span>
          </div>
        ) : period === 'monthly' && monthlyData && hasExpenses ? (
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 font-semibold px-2 pt-3 min-h-[38px]">
            <span>{monthlyData.items.length} Kategori Pengeluaran Terdata</span>
            <span>Distribusi Siklus Berjalan</span>
          </div>
        ) : period === 'cashflow' && cashflowData ? (
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 font-semibold px-2 pt-3 min-h-[38px]">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Pemasukan
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> Pengeluaran
            </span>
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
};
