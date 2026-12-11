import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Chip, Card, CardBody, Progress } from '@heroui/react';
import {
  Building2,
  ShieldCheck,
  ShieldAlert,
  Compass,
  ArrowRight,
  Lock,
  Unlock,
  Wallet,
  Sparkles,
  PlusCircle,
  Layers,
  RotateCcw,
  Smartphone,
  Banknote,
  Plus,
  CreditCard,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { TAUT_EASE } from '../utils/motion';
import { DashboardSummaryResponse, Vault, Account, Transaction } from '../types/api';
import { formatRupiah } from '../utils/formatters';
import { generateSurvivalGuidance, SurvivalGuidance } from '../utils/survivalGuidance';
import { normalizeApiError } from '../utils/errorMessages';
import { isPaidForCurrentPeriod } from '../utils/billStatus';
import { ExpenseCharts } from './ExpenseCharts';
import { CycleSummaryBand } from './CycleSummaryBand';
import { TopCategoriesCard } from './TopCategoriesCard';
import { UpcomingBillsCard } from './UpcomingBillsCard';
import { RecentTransactionsCard } from './RecentTransactionsCard';
import { QuickCaptureBar } from './QuickCaptureBar';
import * as apiClient from '../services/apiClient';

const overviewContainerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.05,
      delayChildren: 0.02,
    },
  },
};

const overviewItemVariants = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.18, ease: TAUT_EASE },
  },
};

export interface OverviewViewProps {
  summary: DashboardSummaryResponse | null;
  vaults: Vault[];
  accounts: Account[];
  transactions?: Transaction[];
  isLoading: boolean;
  hasLoaded?: boolean;
  error?: string | null;
  refreshTrigger: number;
  skipEntranceStagger?: boolean;
  onNavigateToLedger?: () => void;
  onNavigateToVaults: () => void;
  onOpenCreateAccount: () => void;
  onEditAccount?: (account: Account) => void;
  onOpenSimulateModal?: () => void;
  onOpenManualModal?: () => void;
  onOpenLumpSumModal?: () => void;
  onOpenChat?: (prompt?: string) => void;
  onDepositVault?: (vault: Vault) => void;
  onPayBillVault?: (vault: Vault) => void;
  onOpenTransaction?: (tx: Transaction) => void;
  onRefreshData?: () => Promise<void> | void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  summary,
  vaults,
  accounts,
  transactions,
  isLoading,
  hasLoaded = summary !== null,
  error = null,
  refreshTrigger,
  skipEntranceStagger = false,
  onNavigateToLedger,
  onNavigateToVaults,
  onOpenCreateAccount,
  onEditAccount,
  onOpenManualModal,
  onOpenLumpSumModal,
  onOpenChat,
  onDepositVault,
  onPayBillVault,
  onOpenTransaction,
  onRefreshData,
}) => {
  const [, setSearchParams] = useSearchParams();
  const [isQuickCaptureLoading, setIsQuickCaptureLoading] = React.useState<boolean>(false);
  const [quickCaptureToast, setQuickCaptureToast] = React.useState<{ text: string; isError?: boolean } | null>(null);
  const [isSimulationOpen, setIsSimulationOpen] = React.useState<boolean>(false);
  const [simulationNominal, setSimulationNominal] = React.useState<number>(0);
  const [simulationInputValue, setSimulationInputValue] = React.useState<string>('');
  const [quickCaptureDraft, setQuickCaptureDraft] = React.useState<string | undefined>(undefined);

  // ponytail: deterministic client-side simulation; upgrade to multi-cycle forecasting if cycle transitions require rolling bills
  const simulationResults = React.useMemo(() => {
    const operationalFree = Math.max(0, summary?.operational_free_cash ?? 0);
    const daysRemaining = Math.max(1, summary?.days_remaining ?? 1);
    const currentDailyRunway = summary?.daily_safe_runway ?? 0;
    const safeThreshold = summary?.safe_runway_threshold ?? 30000;

    const planned = Math.max(0, simulationNominal);
    const isDeficit = planned > operationalFree;
    const projectedFree = Math.max(0, operationalFree - planned);
    const projectedDailyRunway = Math.floor(projectedFree / daysRemaining);
    const dailyDrop = Math.max(0, currentDailyRunway - projectedDailyRunway);

    let status: 'HEALTHY' | 'WARNING' | 'CRITICAL' = 'HEALTHY';
    let statusCopy = `Belanja aman. Batas Aman Harian Anda masih di atas batas minimum waspada (${formatRupiah(safeThreshold)}/hari).`;

    if (isDeficit || projectedDailyRunway <= 0) {
      status = 'CRITICAL';
      statusCopy = 'Peringatan Defisit: Nominal melebihi Saldo Bebas Pakai saat ini!';
    } else if (projectedDailyRunway < safeThreshold) {
      status = 'WARNING';
      statusCopy = `Waspada: Batas Aman Harian turun di bawah batas minimum waspada (${formatRupiah(safeThreshold)}/hari).`;
    }

    return {
      operationalFree,
      daysRemaining,
      currentDailyRunway,
      safeThreshold,
      planned,
      isDeficit,
      projectedFree,
      projectedFreeCash: projectedFree,
      projectedDailyRunway,
      dailyDrop,
      status,
      statusCopy,
    };
  }, [summary, simulationNominal]);

  // ponytail: Client fallback computes guidance when backend field is absent; upgrade path is consuming backend guidance directly
  const survivalGuidance: SurvivalGuidance = React.useMemo(() => {
    if (summary?.survival_guidance) {
      return summary.survival_guidance;
    }
    return generateSurvivalGuidance(
      summary?.operational_free_cash ?? 0,
      summary?.daily_safe_runway ?? 0,
      summary?.days_remaining ?? 1,
      summary?.safe_runway_threshold ?? 30000
    );
  }, [summary]);

  const guidanceTheme = React.useMemo(() => {
    switch (survivalGuidance.tone) {
      case 'CRITICAL':
        return {
          containerClass: 'bg-rose-500/10 dark:bg-rose-950/20 border-rose-500/25 text-rose-900 dark:text-rose-100',
          badgeClass: 'text-rose-700 dark:text-rose-300',
          icon: <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />,
        };
      case 'WARNING':
        return {
          containerClass: 'bg-amber-500/10 dark:bg-amber-950/20 border-amber-500/25 text-amber-900 dark:text-amber-100',
          badgeClass: 'text-amber-700 dark:text-amber-300',
          icon: <Compass className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />,
        };
      case 'HEALTHY':
      default:
        return {
          containerClass: 'bg-emerald-500/10 dark:bg-emerald-950/20 border-emerald-500/25 text-emerald-900 dark:text-emerald-100',
          badgeClass: 'text-emerald-700 dark:text-emerald-300',
          icon: <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />,
        };
    }
  }, [survivalGuidance.tone]);

  const handleNominalInputChange = (raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      setSimulationNominal(0);
      setSimulationInputValue('');
      return;
    }
    const parsed = parseInt(cleaned, 10);
    setSimulationNominal(parsed);
    setSimulationInputValue(new Intl.NumberFormat('id-ID').format(parsed));
  };

  const handleAddPreset = (amount: number) => {
    const updated = simulationNominal + amount;
    setSimulationNominal(updated);
    setSimulationInputValue(new Intl.NumberFormat('id-ID').format(updated));
  };

  const handleResetSimulation = () => {
    setSimulationNominal(0);
    setSimulationInputValue('');
  };

  const handleQuickCaptureSubmit = async (
    input: string | { text: string; file: File | null },
    fileArg?: File | null
  ): Promise<boolean> => {
    const textStr = typeof input === 'string' ? input.trim() : (input.text || '').trim();
    const fileObj = typeof input === 'string' ? fileArg : input.file;
    if (!textStr && !fileObj) return true;

    setIsQuickCaptureLoading(true);
    try {
      let res;
      if (fileObj) {
        res = await apiClient.submitChatReceipt(fileObj, textStr || undefined);
      } else {
        res = await apiClient.submitChatMessage(textStr);
      }
      setQuickCaptureToast({
        text: res.reply || 'Transaksi berhasil dicatat!',
        isError: false,
      });
      if (onRefreshData) {
        await onRefreshData();
      }
      return true;
    } catch (err: unknown) {
      setQuickCaptureToast({
        text: normalizeApiError(
          err,
          'Transaksi gagal dicatat karena gangguan koneksi atau layanan. Periksa jaringan Anda lalu coba lagi.'
        ),
        isError: true,
      });
      return false;
    } finally {
      setIsQuickCaptureLoading(false);
    }
  };

  const handleQuickCaptureVoiceSubmit = async (blob: Blob, caption?: string): Promise<boolean> => {
    setIsQuickCaptureLoading(true);
    try {
      const res = await apiClient.submitChatVoice(blob, caption);
      setQuickCaptureToast({
        text: res.reply || 'Pesan suara berhasil diproses!',
        isError: false,
      });
      if (onRefreshData) {
        await onRefreshData();
      }
      return true;
    } catch (err: unknown) {
      setQuickCaptureToast({
        text: normalizeApiError(
          err,
          'Pesan suara gagal diproses karena gangguan koneksi atau layanan. Pastikan suara jelas lalu coba lagi.'
        ),
        isError: true,
      });
      return false;
    } finally {
      setIsQuickCaptureLoading(false);
    }
  };

  const activeAccounts = accounts.filter((acc) => acc.is_active !== false);
  const activeAssetAccounts = activeAccounts.filter((acc) => acc.account_type !== 'LIABILITY');
  // Satu sumber: Total Dana dari summary backend; hitung frontend hanya
  // fallback bila summary belum ada. Jumlah rekening tetap dari aset aktif.
  const frontendTotalDana = activeAssetAccounts.reduce(
    (sum, acc) => sum + Number(acc.current_balance || 0),
    0
  );
  const totalDana = Number.isFinite(summary?.total_liquid_cash)
    ? Number(summary?.total_liquid_cash)
    : frontendTotalDana;
  const saldoBebasPakai = summary?.operational_free_cash ?? 0;
  const diamankanDiPosDana = summary?.vault_locked_cash ?? 0;
  const utangPayLater = Number(summary?.total_liability_debt ?? 0);
  const breakdownSum = saldoBebasPakai + diamankanDiPosDana + utangPayLater;
  // Bebas ter-clamp minimum 0 di backend, jadi pecahan bisa melebihi total:
  // jangan klaim sebagai proporsi dalam kasus itu.
  const breakdownExceedsTotal = breakdownSum > totalDana;
  // Penyebut bar tidak boleh lebih kecil dari jumlah pecahan (bebas ter-clamp di backend).
  const breakdownDenominator = Math.max(totalDana, breakdownSum);
  const breakdownPct = (value: number) =>
    breakdownDenominator > 0 ? Math.min(100, Math.max(0, (value / breakdownDenominator) * 100)) : 0;
  const breakdownAriaLabel =
    `${breakdownExceedsTotal ? 'Pecahan dana' : 'Proporsi'} Total Dana ${formatRupiah(totalDana)}: Saldo Bebas Pakai ${formatRupiah(saldoBebasPakai)}, ` +
    `Diamankan di Pos Dana ${formatRupiah(diamankanDiPosDana)}` +
    (utangPayLater > 0 ? `, Utang/PayLater ${formatRupiah(utangPayLater)}` : '') +
    (breakdownExceedsTotal
      ? '. Jumlah pecahan melebihi Total Dana karena Saldo Bebas Pakai dibatasi minimum Rp 0.'
      : '');

  // Enrichment hero: rincian saldo per rekening aset aktif (data props existing).
  const heroAccounts = [...activeAssetAccounts].sort(
    (a, b) => Number(b.current_balance || 0) - Number(a.current_balance || 0)
  );
  const heroTopAccounts = heroAccounts.slice(0, 4);
  const heroRestAccounts = heroAccounts.slice(4);
  const heroRestTotal = heroRestAccounts.reduce(
    (sum, acc) => sum + Number(acc.current_balance || 0),
    0
  );
  const inactiveAccountCount = accounts.filter((acc) => acc.is_active === false).length;

  const getStatusConfig = (status?: string) => {
    switch (status) {
      case 'HEALTHY':
        return {
          label: 'Aman Terkendali',
          color: 'success' as const,
          chipClass: 'bg-emerald-500/15 text-[#0F766E] dark:text-[#10B981] border border-[#10B981]/30 font-extrabold',
          titleColor: 'text-emerald-600 dark:text-emerald-400',
          dotColor: 'bg-emerald-500',
          progressColor: 'success' as const,
        };
      case 'WARNING':
        return {
          label: 'Waspada',
          color: 'warning' as const,
          chipClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-extrabold',
          titleColor: 'text-amber-600 dark:text-amber-400',
          dotColor: 'bg-amber-500',
          progressColor: 'warning' as const,
        };
      case 'CRITICAL':
        return {
          label: 'Hemat Ketat',
          color: 'danger' as const,
          chipClass: 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30 font-extrabold',
          titleColor: 'text-rose-600 dark:text-rose-400',
          dotColor: 'bg-rose-500',
          progressColor: 'danger' as const,
        };
      default:
        return {
          label: status || 'TIDAK DIKETAHUI',
          color: 'default' as const,
          chipClass: 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-zinc-300 dark:border-zinc-700',
          titleColor: 'text-zinc-500 dark:text-zinc-400',
          dotColor: 'bg-zinc-500',
          progressColor: 'default' as const,
        };
    }
  };

  const statusConfig = getStatusConfig(summary?.health_status);
  const dailyRunway = summary?.daily_safe_runway ?? 0;
  const todaySpent = summary?.today_spent ?? 0;
  const remainingBudget = dailyRunway - todaySpent;
  const isOverspent = remainingBudget < 0;

  const spentPercentage = dailyRunway > 0 ? Math.min(100, Math.max(0, Math.round((todaySpent / dailyRunway) * 100))) : (todaySpent > 0 ? 100 : 0);
  const dueSoonCount = (summary?.upcoming_bills ?? []).filter((b) => b.days_until_due <= 7).length;

  const handleOpenCashflowTab = () => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('period', 'cashflow');
      return next;
    }, { replace: true });
  };

  const errorNotice = error && (
    <div role="alert" className="p-4 rounded-2xl border bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300 flex flex-wrap items-center justify-between gap-3 text-sm">
      <div>
        <p className="font-bold">{hasLoaded ? 'Pembaruan ringkasan gagal' : 'Ringkasan belum dapat dimuat'}</p>
        <p>{error}</p>
        {hasLoaded && <p>Menampilkan data terakhir yang berhasil dimuat.</p>}
      </div>
      {onRefreshData && (
        <Button onPress={() => void onRefreshData()} isDisabled={isLoading} variant="light" className="min-h-[38px] text-rose-700 dark:text-rose-300">
          Coba lagi
        </Button>
      )}
    </div>
  );

  if (!hasLoaded || !summary) {
    return errorNotice || (
      <div role="status" aria-label="Memuat ringkasan" aria-busy="true" data-testid="overview-bento-skeleton" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-6 items-stretch">
        {[
          'md:col-span-2 lg:col-span-12 min-h-[76px]',
          'md:col-span-2 lg:col-span-8 lg:row-span-2 min-h-[260px]',
          'lg:col-span-4 min-h-[124px]',
          'lg:col-span-4 min-h-[124px]',
          'lg:col-span-5 min-h-[160px]',
          'lg:col-span-3 min-h-[160px]',
          'md:col-span-2 lg:col-span-4 min-h-[160px]',
          'md:col-span-2 lg:col-span-7 min-h-[340px]',
          'md:col-span-2 lg:col-span-5 min-h-[340px]',
          'md:col-span-2 lg:col-span-7 min-h-[340px]',
          'md:col-span-2 lg:col-span-5 min-h-[340px]',
        ].map((span, i) => (
          <div key={i} aria-hidden="true" className={`${span} bg-white/80 dark:bg-[#141417]/90 border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-6 animate-pulse space-y-6`}>
            <div className="h-3 w-28 bg-slate-200 dark:bg-zinc-800 rounded-md" />
            <div className="h-8 w-44 bg-slate-200 dark:bg-zinc-800 rounded-xl" />
            <div className="h-10 w-full bg-slate-200 dark:bg-zinc-800 rounded-2xl" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <motion.div
      variants={overviewContainerVariants}
      initial={skipEntranceStagger ? false : 'hidden'}
      animate="visible"
      className="space-y-6 text-left pb-8"
    >
      {errorNotice}
      {/* QUICK CAPTURE AI: PALING ATAS RINGKASAN */}
      <motion.div variants={overviewItemVariants} className="w-full">
        <QuickCaptureBar
          onSubmit={handleQuickCaptureSubmit}
          onVoiceSubmit={handleQuickCaptureVoiceSubmit}
          isLoading={isQuickCaptureLoading}
          toastMessage={quickCaptureToast}
          onDismissToast={() => setQuickCaptureToast(null)}
          draftText={quickCaptureDraft}
          onDraftConsumed={() => setQuickCaptureDraft(undefined)}
          onOpenChat={onOpenChat}
        />
      </motion.div>

      {/* PEMASUKAN / PENGELUARAN / SELISIH SIKLUS: tepat di bawah quick chat */}
      <motion.div variants={overviewItemVariants} className="w-full">
        <CycleSummaryBand refreshTrigger={refreshTrigger} onOpenCashflowTab={handleOpenCashflowTab} />
      </motion.div>

      {/* 1. ONBOARDING BANNER (JIKA REKENING KOSONG) */}
      {activeAccounts.length === 0 && (
        <motion.div variants={overviewItemVariants}>
          <Card className="bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5">
            <CardBody className="p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="p-3 bg-teal-500/10 border border-teal-500/30 rounded-2xl shrink-0">
                  <Wallet className="w-5 h-5 text-teal-600 dark:text-teal-400" />
                </div>
                <div>
                  <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
                    Mulai Hitung Batas Aman Harian
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600 dark:text-zinc-400 leading-relaxed mt-1">
                    Tambahkan rekening atau dompet pertama Anda (BCA, GoPay, atau Tunai) untuk mengaktifkan perhitungan otomatis dan melihat batas belanja harian yang aman.
                  </p>
                </div>
              </div>
              <Button
                onPress={onOpenCreateAccount}
                startContent={<Building2 className="w-4 h-4" />}
                className="font-extrabold text-xs py-2.5 px-5 min-h-[42px] rounded-2xl shrink-0 bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white shadow-lg shadow-teal-950/25 active:scale-[0.97] transition-all duration-200 cursor-pointer"
              >
                Tambah Rekening Pertama
              </Button>
            </CardBody>
          </Card>
        </motion.div>
      )}

      {/* BENTO ASIMETRIS 12 KOLOM: span mengikuti kepentingan & isi */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-6 items-stretch">
      {/* D3 (1)+(2): TOTAL DANA HERO + PECAHAN */}
      <motion.div variants={overviewItemVariants} data-testid="total-dana-tile" className="md:col-span-2 lg:col-span-8 lg:row-span-2 h-full">
        <Card className="h-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5">
          <CardBody className="p-6 space-y-5 h-full flex flex-col justify-between" data-testid="total-dana-hero">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold text-slate-600 dark:text-zinc-400">Total Dana</p>
                <p className="text-3xl sm:text-4xl lg:text-5xl font-mono font-black text-slate-900 dark:text-white tabular-nums tracking-tight mt-1">
                  {formatRupiah(totalDana)}
                </p>
                <p className="text-xs text-slate-600 dark:text-zinc-400 mt-1">
                  <span>dari {activeAssetAccounts.length} rekening aktif</span>
                  {inactiveAccountCount > 0 && <span>, {inactiveAccountCount} rekening nonaktif tidak dihitung</span>}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 items-center flex-1">
            <div data-testid="dana-breakdown" className="space-y-4">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-400">Komposisi Dana</p>
              <div
                role="img"
                aria-label={breakdownAriaLabel}
                className="flex h-2.5 w-full rounded-full overflow-hidden bg-slate-200 dark:bg-zinc-800"
              >
                <span aria-hidden="true" className="h-full bg-emerald-500" style={{ width: `${breakdownPct(saldoBebasPakai)}%` }} />
                <span aria-hidden="true" className="h-full bg-amber-500" style={{ width: `${breakdownPct(diamankanDiPosDana)}%` }} />
                {utangPayLater > 0 && (
                  <span aria-hidden="true" className="h-full bg-rose-500" style={{ width: `${breakdownPct(utangPayLater)}%` }} />
                )}
              </div>
              <div aria-hidden="true" className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] font-bold text-slate-600 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-emerald-500" />Saldo Bebas Pakai {formatRupiah(saldoBebasPakai)}</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-500" />Diamankan di Pos Dana {formatRupiah(diamankanDiPosDana)}</span>
                {utangPayLater > 0 && (
                  <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-rose-500" />Utang/PayLater {formatRupiah(utangPayLater)}</span>
                )}
              </div>
              {breakdownExceedsTotal && (
                <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                  Jumlah pecahan melebihi Total Dana karena Saldo Bebas Pakai dibatasi minimum Rp 0.
                </p>
              )}
            </div>

            <div data-testid="hero-account-breakdown" className="space-y-2">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-400">Saldo per Rekening Aktif</p>
              {heroTopAccounts.length === 0 ? (
                <p className="text-[11px] text-slate-600 dark:text-zinc-400">Belum ada rekening aktif. Tambahkan rekening pertama Anda untuk mulai menghitung.</p>
              ) : (
                <ul className="space-y-1.5">
                  {heroTopAccounts.map((acc) => (
                    <li key={acc.id} className="flex items-center justify-between gap-3 text-xs">
                      <span className="font-semibold text-slate-700 dark:text-zinc-300 truncate">{acc.name}</span>
                      <span className="flex items-baseline gap-2 shrink-0">
                        <span className="text-[10px] font-bold text-slate-600 dark:text-zinc-400 tabular-nums">
                          {totalDana > 0 ? `${Math.round((Number(acc.current_balance || 0) / totalDana) * 100)}%` : '0%'}
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">{formatRupiah(acc.current_balance)}</span>
                      </span>
                    </li>
                  ))}
                  {heroRestAccounts.length > 0 && (
                    <li className="flex items-center justify-between gap-3 text-xs">
                      <span className="font-semibold text-slate-600 dark:text-zinc-400">+{heroRestAccounts.length} rekening lain</span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">{formatRupiah(heroRestTotal)}</span>
                    </li>
                  )}
                </ul>
              )}
            </div>
            </div>

            <div className="grid grid-cols-3 gap-3 pt-4 border-t border-slate-200/60 dark:border-zinc-800/80">
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-400">Rekening Aktif</p>
                <p className="text-sm font-mono font-black text-slate-900 dark:text-white tabular-nums mt-0.5">{activeAssetAccounts.length}</p>
              </div>
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-400">Sisa Siklus</p>
                <p className="text-sm font-mono font-black text-slate-900 dark:text-white tabular-nums mt-0.5">{summary?.days_remaining ?? 0} hari tersisa</p>
              </div>
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-400">Jatah Aman</p>
                <p className="text-sm font-mono font-black text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">{formatRupiah(dailyRunway)}<span className="text-[10px] font-bold text-slate-600 dark:text-zinc-400"> /hari</span></p>
              </div>
            </div>
          </CardBody>
        </Card>
      </motion.div>

      <motion.div variants={overviewItemVariants} data-testid="saldo-bebas-tile" className="lg:col-span-4 h-full">
        <Card className="h-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5">
          <CardBody className="p-6 h-full flex flex-col justify-between">
                <div className="space-y-1.5 flex flex-col h-full w-full">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                    Saldo Bebas Pakai
                  </p>
                  <p className="text-xl font-mono font-black text-slate-900 dark:text-white tabular-nums">
                    {formatRupiah(saldoBebasPakai)}
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                    Sisa dana yang bebas Anda gunakan tanpa mengganggu tagihan dan tabungan. {summary?.days_remaining ?? 0} hari lagi.
                  </p>
                  <Button
                    size="sm"
                    variant="bordered"
                    onPress={onOpenManualModal}
                    className="mt-auto min-h-[40px] text-xs font-extrabold rounded-2xl bg-slate-100 dark:bg-zinc-900/80 text-slate-700 dark:text-zinc-200 hover:bg-slate-200 dark:hover:bg-zinc-800 border border-slate-200/80 dark:border-zinc-800/80 transition-all active:scale-[0.97] cursor-pointer"
                    startContent={<PlusCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                  >
                    Catat Manual
                  </Button>
                </div>

          </CardBody>
        </Card>
      </motion.div>

      {/* D3 (3): KONDISI & JATAH AMAN HARIAN */}
      <motion.div variants={overviewItemVariants} data-testid="kondisi-tile" className="lg:col-span-4 h-full">
            {/* Card 1: Batas Aman Harian */}
            <Card className="h-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5 p-6 flex flex-col justify-between">
              <CardBody className="p-0 flex flex-col justify-between h-full space-y-4">
                <div>
                  <div className="flex items-center justify-between gap-2 border-b border-slate-200/60 dark:border-zinc-800/60 pb-3 mb-3">
                    <span className={`text-[10px] font-extrabold uppercase tracking-wider ${statusConfig.titleColor}`}>
                      Kondisi: {statusConfig.label}
                    </span>
                    <span className={`w-2 h-2 rounded-full ${statusConfig.dotColor || 'bg-emerald-500'}`} />
                  </div>
                  <p className="text-xs font-bold text-slate-600 dark:text-zinc-400">Batas Aman Harian</p>
                  <div className="flex items-baseline gap-1.5 mt-1">
                    <span className="text-2xl sm:text-3xl font-mono font-black text-slate-900 dark:text-white tabular-nums tracking-tight">
                      {formatRupiah(dailyRunway)}
                    </span>
                    <span className="text-slate-600 dark:text-zinc-400 text-xs font-bold">/ hari</span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1">
                    Batas belanja harian Anda agar tetap aman sampai siklus baru.
                  </p>

                  {/* Progress bar */}
                  <div className="mt-3.5 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-zinc-400">
                      <span>Terpakai: <strong className="text-slate-900 dark:text-white font-mono">{formatRupiah(todaySpent)}</strong></span>
                      <span className={isOverspent ? 'text-amber-700 dark:text-amber-400 font-bold' : 'text-emerald-700 dark:text-emerald-400 font-bold font-mono'}>
                        {isOverspent ? `+${formatRupiah(Math.abs(remainingBudget))}` : `Sisa ${formatRupiah(remainingBudget)}`}
                      </span>
                    </div>
                    <Progress
                      size="sm"
                      radius="full"
                      value={spentPercentage}
                      color={isOverspent ? 'warning' : statusConfig.progressColor}
                      aria-label="Progres Pengeluaran Hari Ini"
                      className="h-2"
                    />
                  </div>
                </div>

                <Button
                  size="sm"
                  variant={isSimulationOpen ? 'flat' : 'bordered'}
                  onPress={() => setIsSimulationOpen(!isSimulationOpen)}
                  aria-expanded={isSimulationOpen}
                  aria-controls="runway-simulation-panel"
                  className={`w-full min-h-[40px] text-xs font-extrabold rounded-2xl transition-all active:scale-[0.97] cursor-pointer ${
                    isSimulationOpen
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                      : 'bg-slate-100 dark:bg-zinc-900/80 text-slate-700 dark:text-zinc-200 hover:bg-slate-200 dark:hover:bg-zinc-800 border border-slate-200/80 dark:border-zinc-800/80'
                  }`}
                  startContent={<Sparkles className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                >
                  {isSimulationOpen ? 'Tutup Simulasi' : 'Simulasi Belanja'}
                </Button>
              </CardBody>
            </Card>
      </motion.div>

      {/* PANEL SIMULASI PENGELUARAN IN-PLACE */}
      <AnimatePresence>
        {isSimulationOpen && (
          <motion.div
            id="runway-simulation-panel"
            data-testid="runway-simulation-panel"
            role="region"
            aria-label="Simulasi Pengeluaran Hero"
            initial={{ opacity: 0, scaleY: 0.96, y: -8 }}
            animate={{ opacity: 1, scaleY: 1, y: 0 }}
            exit={{ opacity: 0, scaleY: 0.96, y: -8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            style={{ originY: 0 }}
            className="overflow-hidden md:col-span-2 lg:col-span-12"
          >
            <Card className="bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-emerald-500/30 dark:border-emerald-500/20 rounded-[28px] shadow-xl p-6 sm:p-8">
              <CardBody className="p-0 space-y-4">
                {/* Header with Title and Reset */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200/60 dark:border-zinc-800/80">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-emerald-500 shrink-0" />
                    <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                      Simulasi Rencana Belanja
                    </h3>
                  </div>
                  <Button
                    size="sm"
                    variant="light"
                    onPress={handleResetSimulation}
                    className="text-xs text-slate-600 dark:text-zinc-400 hover:text-rose-500 min-h-[38px] px-2.5 rounded-xl font-bold self-end sm:self-auto"
                  >
                    <RotateCcw className="w-3.5 h-3.5 mr-1" />
                    Reset
                  </Button>
                </div>

                {/* Currency Input & Quick Chips */}
                <div className="space-y-3">
                  <label
                    htmlFor="simulation-nominal-input"
                    className="text-xs font-bold text-slate-700 dark:text-zinc-300 block"
                  >
                    Rencana Belanja (Pengeluaran di Luar Rutinitas)
                  </label>

                  <div className="relative flex items-center">
                    <span className="absolute left-3.5 text-sm font-bold text-slate-600 dark:text-zinc-400 select-none">
                      Rp
                    </span>
                    <input
                      id="simulation-nominal-input"
                      type="text"
                      inputMode="numeric"
                      placeholder="Contoh: 150.000"
                      value={simulationInputValue}
                      onChange={(e) => handleNominalInputChange(e.target.value)}
                      className="w-full pl-11 pr-4 py-2.5 bg-white dark:bg-zinc-950/80 border border-slate-200/80 dark:border-zinc-700/80 rounded-2xl text-sm font-mono font-bold text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 transition-all"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-400 mr-1 select-none">
                      Tambah Cepat:
                    </span>
                    {[
                      { label: '+50rb', amount: 50000, ariaLabel: 'Tambah 50 ribu rupiah' },
                      { label: '+100rb', amount: 100000, ariaLabel: 'Tambah 100 ribu rupiah' },
                      { label: '+250rb', amount: 250000, ariaLabel: 'Tambah 250 ribu rupiah' },
                      { label: '+500rb', amount: 500000, ariaLabel: 'Tambah 500 ribu rupiah' },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        aria-label={preset.ariaLabel}
                        onClick={() => handleAddPreset(preset.amount)}
                        className="min-h-[38px] min-w-[38px] px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 border border-slate-200/80 dark:border-zinc-700/80 transition-all cursor-pointer select-none active:scale-95"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Side-by-Side Comparison Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {/* Realita Saat Ini */}
                  <div className="bg-white dark:bg-zinc-950/60 border border-slate-200/80 dark:border-zinc-800/80 rounded-2xl p-4 flex flex-col justify-between space-y-3">
                    <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-zinc-800/60 pb-2.5">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-400">
                        Realita Saat Ini
                      </span>
                      <Chip
                        size="sm"
                        variant="flat"
                        className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 font-extrabold"
                      >
                        STATUS SAAT INI
                      </Chip>
                    </div>

                    <div>
                      <div className="text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                        Batas Aman Harian Saat Ini
                      </div>
                      <div className="flex items-baseline gap-1.5 mt-0.5">
                        <span className="text-xl sm:text-2xl font-mono font-black text-slate-900 dark:text-white tabular-nums">
                          {formatRupiah(summary?.daily_safe_runway ?? 0)}
                        </span>
                        <span className="text-slate-600 dark:text-zinc-400 text-xs font-bold">/ hari</span>
                      </div>
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-zinc-800/60 text-xs">
                      <div className="flex items-center justify-between text-slate-600 dark:text-zinc-400">
                        <span>Sisa Batas Hari Ini:</span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                          {formatRupiah(remainingBudget)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-zinc-400">
                        <span>Saldo Bebas Pakai:</span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                          {formatRupiah(summary?.operational_free_cash ?? 0)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Jika Jadi Beli */}
                  <div
                    data-testid="projected-card"
                    aria-live="polite"
                    className={`bg-white dark:bg-zinc-950/60 border rounded-2xl p-4 flex flex-col justify-between space-y-3 transition-colors ${
                      simulationResults.status === 'CRITICAL'
                        ? 'border-rose-500/40 bg-rose-500/[0.02]'
                        : simulationResults.status === 'WARNING'
                        ? 'border-amber-500/40 bg-amber-500/[0.02]'
                        : 'border-emerald-500/40 bg-emerald-500/[0.02]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-zinc-800/60 pb-2.5">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-900 dark:text-white">
                        Jika Jadi Beli
                      </span>
                      <Chip
                        size="sm"
                        variant="flat"
                        data-testid="simulation-status-badge"
                        className={`text-[10px] px-2.5 py-0.5 rounded-full font-black ${
                          simulationResults.status === 'CRITICAL'
                            ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30'
                            : simulationResults.status === 'WARNING'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'
                            : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30'
                        }`}
                      >
                        {simulationResults.status === 'CRITICAL'
                          ? 'Defisit'
                          : simulationResults.status === 'WARNING'
                          ? 'Waspada'
                          : 'Aman'}
                      </Chip>
                    </div>

                    <div>
                      <div className="text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                        Proyeksi Batas Aman Harian
                      </div>
                      <div className="flex items-baseline gap-1.5 mt-0.5">
                        <span
                          data-testid="projected-daily-runway"
                          className={`text-xl sm:text-2xl font-mono font-black tabular-nums ${
                            simulationResults.status === 'CRITICAL'
                              ? 'text-rose-600 dark:text-rose-400'
                              : simulationResults.status === 'WARNING'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {formatRupiah(simulationResults.projectedDailyRunway)}
                        </span>
                        <span className="text-slate-600 dark:text-zinc-400 text-xs font-bold">/ hari</span>
                      </div>
                      <div className="text-xs font-medium text-slate-600 dark:text-zinc-400 mt-1 flex items-center gap-1">
                        <span>Dampak:</span>
                        <span
                          data-testid="simulation-daily-drop"
                          className="font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums"
                        >
                          -{formatRupiah(simulationResults.dailyDrop)}
                        </span>
                        <span>/ hari</span>
                      </div>
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-zinc-800/60 text-xs">
                      <div className="flex items-center justify-between text-slate-600 dark:text-zinc-400">
                        <span>Sisa Saldo Bebas Pakai:</span>
                        <span
                          data-testid="projected-free-cash"
                          className="font-mono font-bold text-slate-900 dark:text-white tabular-nums"
                        >
                          {formatRupiah(simulationResults.projectedFreeCash)}
                        </span>
                      </div>
                      <div className="text-[11px] leading-relaxed pt-1">
                        <span
                          className={
                            simulationResults.status === 'CRITICAL'
                              ? 'text-rose-600 dark:text-rose-400 font-semibold'
                              : simulationResults.status === 'WARNING'
                              ? 'text-amber-700 dark:text-amber-400 font-semibold'
                              : 'text-emerald-700 dark:text-emerald-400 font-semibold'
                          }
                        >
                          {simulationResults.statusCopy}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Action Footer Bridge */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2">
                  <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                    Simulasi murni evaluasi visual dan tidak mengubah saldo atau riwayat transaksi Anda.
                  </p>
                  <Button
                    onPress={() => {
                      setQuickCaptureDraft(`Beli Rp ${new Intl.NumberFormat('id-ID').format(simulationNominal)}`);
                      setIsSimulationOpen(false);
                    }}
                    isDisabled={simulationNominal <= 0}
                    disabled={simulationNominal <= 0}
                    className="min-h-[40px] bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white font-extrabold text-xs px-5 rounded-xl shadow-md shadow-teal-950/20 active:scale-[0.97] transition-all shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Lanjut Catat Pengeluaran <ArrowRight className="w-3.5 h-3.5 ml-1 inline" />
                  </Button>
                </div>
              </CardBody>
            </Card>
          </motion.div>
        )}
      </AnimatePresence>

      {/* CONTEXTUAL SURVIVAL GUIDANCE BANNER */}
      {activeAccounts.length > 0 && survivalGuidance.tone !== 'HEALTHY' && (
        <motion.div
          variants={overviewItemVariants}
          data-testid="survival-guidance-banner"
          className={`rounded-2xl p-4 border transition-all md:col-span-2 lg:col-span-12 ${guidanceTheme.containerClass}`}
        >
          <div className="flex items-start gap-3">
            {guidanceTheme.icon}
            <div className="flex-1 space-y-1.5 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`text-xs font-black tracking-wide uppercase px-2 py-0.5 rounded-md bg-white/40 dark:bg-black/20 ${guidanceTheme.badgeClass}`}>
                  {survivalGuidance.headline}
                </span>
              </div>
              <p className="text-xs sm:text-sm font-medium leading-relaxed opacity-95">
                {survivalGuidance.message}
              </p>
              <div className="pt-1 text-[11px] sm:text-xs font-semibold opacity-90">
                <span className="font-bold">Langkah Praktis: </span>
                {survivalGuidance.tactical_action}
              </div>

              {/* Tactical Action Buttons */}
              <div className="flex flex-wrap items-center gap-2 pt-2">
                {survivalGuidance.tone === 'CRITICAL' && (summary?.operational_free_cash ?? 0) <= 0 ? (
                  <Button
                    size="sm"
                    variant="flat"
                    onPress={onNavigateToVaults}
                    className="min-h-[38px] text-xs font-extrabold rounded-xl bg-rose-600 text-white hover:bg-rose-700 active:scale-[0.97] transition-all cursor-pointer shadow-sm"
                    endContent={<ArrowRight className="w-3.5 h-3.5" />}
                  >
                    Lihat Pos Simpanan
                  </Button>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="flat"
                      onPress={() => setIsSimulationOpen(true)}
                      startContent={<Sparkles className="w-3.5 h-3.5 text-emerald-500" />}
                      className="min-h-[38px] text-xs font-extrabold rounded-xl bg-slate-900/10 dark:bg-white/10 hover:bg-slate-900/20 dark:hover:bg-white/20 active:scale-[0.97] transition-all cursor-pointer"
                    >
                      Buka Simulasi Belanja
                    </Button>
                    <Button
                      size="sm"
                      variant="light"
                      onPress={onNavigateToVaults}
                      className="min-h-[38px] text-xs font-bold rounded-xl text-slate-700 dark:text-zinc-300 hover:text-teal-600 active:scale-[0.97] transition-all cursor-pointer"
                      endContent={<ArrowRight className="w-3.5 h-3.5" />}
                    >
                      Lihat Pos Dana
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        </motion.div>
      )}

      <motion.div variants={overviewItemVariants} data-testid="pos-dana-tile" className={`${utangPayLater > 0 ? 'lg:col-span-5' : 'md:col-span-2 lg:col-span-8'} h-full`}>
        <Card className="h-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5">
          <CardBody className="p-6 h-full flex flex-col justify-between">
                <div className="space-y-1.5 flex flex-col h-full w-full">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                    Diamankan di Pos Dana
                  </p>
                  <p className="text-xl font-mono font-black text-slate-900 dark:text-white tabular-nums">
                    {formatRupiah(diamankanDiPosDana)}
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                    Disisihkan untuk membayar tagihan dan tabungan impian Anda. {vaults.length} Pos Dana Aktif,{' '}
                    {dueSoonCount > 0 ? `${dueSoonCount} Tagihan H-7` : 'H-7 Bersih'}.
                  </p>
                  <Button
                    size="sm"
                    variant="bordered"
                    onPress={onOpenLumpSumModal}
                    className="mt-auto min-h-[40px] text-xs font-extrabold rounded-2xl bg-slate-100 dark:bg-zinc-900/80 text-slate-700 dark:text-zinc-200 hover:bg-slate-200 dark:hover:bg-zinc-800 border border-slate-200/80 dark:border-zinc-800/80 transition-all active:scale-[0.97] cursor-pointer"
                    startContent={<Layers className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                  >
                    Alokasikan Dana ke Pos
                  </Button>
                </div>

          </CardBody>
        </Card>
      </motion.div>

      {utangPayLater > 0 && (
        <motion.div variants={overviewItemVariants} data-testid="utang-tile" className="lg:col-span-3 h-full">
          <Card className="h-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5">
            <CardBody className="p-6 h-full flex flex-col justify-between">
                  <div className="space-y-1.5" data-testid="liability-debt-badge">
                    <p className="text-[11px] font-extrabold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                      Utang/PayLater
                    </p>
                    <p className="text-xl font-mono font-black text-slate-900 dark:text-white tabular-nums">
                      {formatRupiah(utangPayLater)}
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                      Tagihan berjalan yang sudah mengurangi Saldo Bebas Pakai Anda.
                    </p>
                  </div>
            </CardBody>
          </Card>
        </motion.div>
      )}

        <div data-testid="rekening-tile" className="w-full h-full flex flex-col md:col-span-2 lg:col-span-4">
          <Card className="w-full h-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5 flex flex-col justify-between">
            <CardBody className="p-6 flex flex-col h-full">
              <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-200/60 dark:border-zinc-800/80">
                <div className="flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-emerald-500" />
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Rekening &amp; Dompet</h3>
                </div>
                <Button
                  size="sm"
                  variant="light"
                  onPress={onOpenCreateAccount}
                  endContent={<ArrowRight className="w-3.5 h-3.5" />}
                  className="text-xs font-bold text-slate-600 dark:text-zinc-400 hover:text-teal-600 bg-transparent p-1 min-h-[38px] rounded-xl active:scale-[0.97] transition-all duration-200 cursor-pointer"
                >
                  Kelola
                </Button>
              </div>
              {accounts.length > 0 ? (
        <motion.div
          variants={overviewItemVariants}
          data-testid="account-capsule-strip"
          className="flex flex-wrap items-center gap-2 py-1 text-xs select-none"
        >
          {accounts
            .filter((acc) => acc.is_active !== false)
            .map((acc) => {
              const isLiability = acc.account_type === 'LIABILITY';
              const getAccountIcon = (type: string) => {
                if (type === 'LIABILITY') return CreditCard;
                if (type === 'EWALLET') return Smartphone;
                if (type === 'CASH') return Banknote;
                return Building2;
              };
              const AccIcon = getAccountIcon(acc.account_type);
              return (
                <div
                  key={acc.id}
                  className={`flex items-center gap-1.5 px-3 py-1 min-h-[38px] rounded-full shadow-xs shrink-0 transition-all duration-200 ${
                    isLiability
                      ? 'bg-rose-500/5 dark:bg-rose-500/10 border border-rose-500/30 dark:border-rose-500/20 text-rose-950 dark:text-rose-100 hover:border-rose-500/50'
                      : 'bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800 text-slate-800 dark:text-zinc-200 hover:border-emerald-500/40'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onEditAccount?.(acc)}
                    aria-label={`Ubah rekening ${acc.name}`}
                    className="flex items-center gap-2 min-h-[38px] text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 rounded-full px-0.5"
                  >
                    <AccIcon className={`w-3.5 h-3.5 shrink-0 ${isLiability ? 'text-rose-500' : 'text-emerald-500'}`} />
                    <span className="font-semibold text-slate-700 dark:text-zinc-300">{acc.name}:</span>
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        isLiability ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {isLiability ? `Tagihan ${formatRupiah(acc.current_balance)}` : formatRupiah(acc.current_balance)}
                    </span>
                  </button>
                  {isLiability && Number(acc.current_balance) > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenManualModal?.();
                      }}
                      className="ml-1 px-3 py-1.5 min-h-[38px] rounded-full bg-rose-500/20 hover:bg-rose-500/30 text-rose-700 dark:text-rose-300 text-[10px] font-extrabold transition-all active:scale-[0.97] cursor-pointer select-none"
                      aria-label={`Lunasi tagihan ${acc.name}`}
                    >
                      Lunasi
                    </button>
                  )}
                </div>
              );
            })}

          <button
            type="button"
            onClick={onOpenCreateAccount}
            className="flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-full bg-teal-500/10 hover:bg-teal-500/20 text-teal-700 dark:text-teal-400 border border-teal-500/30 text-xs font-bold shrink-0 transition-all duration-200 active:scale-[0.97] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Tambah Rekening</span>
          </button>
        </motion.div>
              ) : (
                <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
                  Belum ada rekening. Tambahkan rekening atau dompet pertama Anda lewat tombol Kelola.
                </p>
              )}
            </CardBody>
          </Card>
        </div>
      <motion.div variants={overviewItemVariants} data-testid="analitik-tile" className="md:col-span-2 lg:col-span-7 h-full">
        <div className="space-y-6 h-full">
          <ExpenseCharts refreshTrigger={refreshTrigger} />
          <TopCategoriesCard refreshTrigger={refreshTrigger} />
        </div>
      </motion.div>
        <div data-testid="transaksi-tile" className="w-full min-h-[380px] h-full flex flex-col md:col-span-2 lg:col-span-5">
          <RecentTransactionsCard
            transactions={transactions ?? []}
            isLoading={isLoading && !hasLoaded}
            onViewAll={onNavigateToLedger}
            onOpenTransaction={onOpenTransaction}
          />
        </div>
        <div data-testid="pengingat-tile" className="w-full min-h-[340px] h-full flex flex-col md:col-span-2 lg:col-span-7">
          <UpcomingBillsCard
            bills={summary?.upcoming_bills}
            isLoading={isLoading && !hasLoaded}
            vaults={vaults}
            onDepositVault={onDepositVault}
            onPayBillVault={onPayBillVault}
          />
        </div>

        {/* Col 2: Komitmen & Vaults Prioritas */}
        <div data-testid="pos-prioritas-tile" className="w-full h-full flex flex-col md:col-span-2 lg:col-span-5">
          <Card className="w-full h-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-lg shadow-black/5 flex flex-col justify-between">
            <CardBody className="p-6 flex flex-col justify-start h-full">
              <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-200/60 dark:border-zinc-800/80">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-500" />
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Pos Dana Prioritas</h3>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="light"
                    onPress={onNavigateToVaults}
                    aria-label="Lihat Semua Pos Dana"
                    endContent={<ArrowRight className="w-3.5 h-3.5" />}
                    className="text-xs font-bold text-slate-600 dark:text-zinc-400 hover:text-teal-600 bg-transparent p-1 min-h-[38px] rounded-xl active:scale-[0.97] transition-all duration-200 cursor-pointer"
                  >
                    Lihat Semua Pos Dana
                  </Button>
                </div>
              </div>

              {isLoading && !hasLoaded ? (
                <div data-testid="priority-vaults-skeleton" className="space-y-3 py-2 animate-pulse">
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="bg-slate-50/90 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 rounded-2xl p-3.5 space-y-2 h-16 flex flex-col justify-between"
                    >
                      <div className="flex justify-between items-center">
                        <div className="h-3 w-28 bg-slate-200 dark:bg-zinc-800 rounded" />
                        <div className="h-3 w-10 bg-slate-200 dark:bg-zinc-800 rounded" />
                      </div>
                      <div className="h-1.5 w-full bg-slate-200 dark:bg-zinc-800 rounded-full" />
                    </div>
                  ))}
                </div>
              ) : vaults.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-600 dark:text-zinc-400 font-medium my-auto">
                  Belum ada Pos Dana aktif.
                </div>
              ) : (
                <div className="space-y-3">
                  {vaults.slice(0, 3).map((vault) => {
                    const pct =
                      vault.target_amount > 0
                        ? Math.min(100, Math.round((vault.allocated_amount / vault.target_amount) * 100))
                        : 100;
                    const isPaid =
                      vault.vault_type === 'FIXED_BILL' &&
                      isPaidForCurrentPeriod(vault.last_paid_at, vault.target_date);
                    return (
                      <div
                        key={vault.id}
                        className="bg-slate-50/90 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 rounded-2xl p-3.5 flex flex-col justify-between shadow-2xs"
                      >
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-xs font-bold text-slate-800 dark:text-white truncate max-w-[180px]">
                            {vault.name}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {vault.is_locked ? (
                              <Lock className="w-3 h-3 text-slate-600 dark:text-zinc-400" />
                            ) : (
                              <Unlock className="w-3 h-3 text-slate-600 dark:text-zinc-400" />
                            )}
                            {isPaid && (
                              <span className="inline-flex items-center bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-[10px] font-extrabold px-2 py-0.5 rounded-lg shrink-0">
                                Lunas
                              </span>
                            )}
                            <span className="text-[10px] font-mono font-bold text-emerald-700 dark:text-emerald-400">{pct}%</span>
                          </div>
                        </div>

                        <div
                          role="progressbar"
                          aria-valuenow={pct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label={`Progres ${vault.name}`}
                          className="h-2 w-full bg-slate-200 dark:bg-zinc-800 rounded-full overflow-hidden my-1.5"
                        >
                          <motion.div
                            initial={{ width: 0 }}
                            animate={{ width: `${pct}%` }}
                            transition={{ duration: 0.3, ease: 'easeOut' }}
                            className="h-full bg-gradient-to-r from-[#0F766E] to-[#10B981] rounded-full"
                          />
                        </div>

                        <div className="flex items-center justify-between text-[11px] font-mono font-bold tabular-nums">
                          <span className="text-slate-900 dark:text-white">{formatRupiah(vault.allocated_amount)}</span>
                          <span className="text-slate-600 dark:text-zinc-400">/ {formatRupiah(vault.target_amount)}</span>
                        </div>

                        {(onDepositVault || onPayBillVault) && (
                          <div className="pt-2">
                            {vault.vault_type === 'FIXED_BILL' ? (
                              <button
                                type="button"
                                onClick={() => onPayBillVault?.(vault)}
                                className="w-full py-1.5 px-3 rounded-xl text-[11px] font-extrabold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 transition-all text-center min-h-[38px] flex items-center justify-center cursor-pointer select-none active:scale-[0.97]"
                              >
                                Bayar Tagihan
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onDepositVault?.(vault)}
                                className="w-full py-1.5 px-3 rounded-xl text-[11px] font-extrabold bg-teal-500/15 text-teal-700 dark:text-teal-400 border border-teal-500/30 hover:bg-teal-500/25 transition-all text-center min-h-[38px] flex items-center justify-center cursor-pointer select-none active:scale-[0.97]"
                              >
                                Tambah Dana
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </motion.div>
  );
};
