import React, { useState } from 'react';
import { Button } from '@heroui/react';
import { PlusCircle, Tag, Download } from 'lucide-react';
import { Transaction, Account, Category, TransactionFilterParams, Vault } from '../types/api';
import { downloadTransactionsCSV } from '../services/apiClient';
import { useToast } from '../context/ToastContext';
import { normalizeApiError } from '../utils/errorMessages';
import { TransactionsTable } from './TransactionsTable';

export interface LedgerViewProps {
  transactions: Transaction[];
  accounts: Account[];
  categories: Category[];
  vaults?: Vault[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  activeFilters?: TransactionFilterParams;
  onExportCSV?: () => Promise<void> | void;
  onParamsChange: (params: TransactionFilterParams) => void;
  onPageChange: (page: number) => void;
  onDeleteTransaction: (id: string) => Promise<void> | void;
  onEditTransaction: (tx: Transaction) => void;
  onOpenManualModal: () => void;
  onOpenSimulateModal?: () => void;
  onOpenCategoryModal: () => void;
  isLoading?: boolean;
}

export const LedgerView: React.FC<LedgerViewProps> = ({
  transactions,
  accounts,
  categories,
  vaults,
  total,
  page,
  pageSize,
  totalPages,
  activeFilters,
  onExportCSV,
  onParamsChange,
  onPageChange,
  onDeleteTransaction,
  onEditTransaction,
  onOpenManualModal,
  onOpenSimulateModal: _onOpenSimulateModal,
  onOpenCategoryModal,
  isLoading = false,
}) => {
  const { showToast } = useToast();
  const [isExporting, setIsExporting] = useState<boolean>(false);

  const handleExport = async () => {
    if (onExportCSV) {
      await onExportCSV();
      return;
    }
    try {
      setIsExporting(true);
      await downloadTransactionsCSV(activeFilters);
      showToast({ type: 'success', message: 'Data transaksi berhasil diunduh (CSV).' });
    } catch (err) {
      showToast({
        type: 'error',
        message: normalizeApiError(
          err,
          'File CSV gagal diunduh karena kendala koneksi atau layanan. Periksa jaringan Anda lalu coba lagi.'
        ),
      });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-6 text-left select-none">
      {/* Header with Title and Pro Actions */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-white/80 dark:bg-[#141417] backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 p-5 rounded-[28px] shadow-xl shadow-black/5">
        <div>
          <h2 className="text-lg font-black text-slate-900 dark:text-white tracking-tight">
            Riwayat Transaksi
          </h2>
          <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium mt-0.5">
            Semua transaksi masuk, keluar, dan transfer Anda tercatat otomatis dan rapi.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <Button
            size="sm"
            variant="flat"
            isLoading={isExporting}
            isDisabled={isExporting}
            onPress={handleExport}
            startContent={!isExporting ? <Download className="w-3.5 h-3.5 text-slate-600 dark:text-zinc-400" /> : undefined}
            className="bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700/80 min-h-[38px] rounded-xl text-xs font-semibold"
          >
            {isExporting ? 'Mengunduh CSV...' : 'Unduh CSV'}
          </Button>

          <Button
            size="sm"
            variant="flat"
            onPress={onOpenCategoryModal}
            aria-label="Kelola Kategori"
            startContent={<Tag className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />}
            className="bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 font-extrabold min-h-[40px] rounded-2xl text-xs border border-emerald-500/20 transition-all"
          >
            Kelola Kategori
          </Button>

          <Button
            size="sm"
            onPress={onOpenManualModal}
            aria-label="Catat Manual"
            startContent={<PlusCircle className="w-4 h-4" />}
            className="bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 text-white font-extrabold min-h-[40px] rounded-2xl text-xs shadow-lg shadow-emerald-900/20 transition-all"
          >
            Catat Manual
          </Button>
        </div>
      </div>

      {/* High-density Ledger Table with Multi-filter Toolbar */}
      <TransactionsTable
        transactions={transactions}
        accounts={accounts}
        categories={categories}
        vaults={vaults}
        total={total}
        page={page}
        pageSize={pageSize}
        totalPages={totalPages}
        onParamsChange={onParamsChange}
        onPageChange={onPageChange}
        onDelete={onDeleteTransaction}
        onEdit={onEditTransaction}
        isLoading={isLoading}
        hideHeader
      />
    </div>
  );
};