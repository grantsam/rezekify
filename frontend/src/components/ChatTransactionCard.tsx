import React, { useState, useEffect } from 'react';
import { ArrowUpRight, Loader2, Trash2 } from 'lucide-react';
import { TransactionSummary } from '../types/api';
import { normalizeApiError } from '../utils/errorMessages';

export interface ChatTransactionCardProps {
  transaction: TransactionSummary;
  onCancel: (id: string) => Promise<void> | void;
  onViewLedger?: () => void;
  isInitiallyCancelled?: boolean;
}

const formatCurrency = (val: number): string => {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(val);
};

export const ChatTransactionCard: React.FC<ChatTransactionCardProps> = ({
  transaction,
  onCancel,
  onViewLedger,
  isInitiallyCancelled = false,
}) => {
  const [isCancelled, setIsCancelled] = useState(Boolean(isInitiallyCancelled));
  const [isCanceling, setIsCanceling] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setIsCancelled(Boolean(isInitiallyCancelled));
  }, [isInitiallyCancelled]);

  const handleCancel = async () => {
    if (isCanceling || isCancelled) return;
    setIsCanceling(true);
    setDeleteError(null);
    try {
      await onCancel(transaction.id);
      setIsCancelled(true);
      setConfirmingCancel(false);
    } catch (err) {
      setDeleteError(
        normalizeApiError(
          err,
          'Transaksi gagal dihapus karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsCanceling(false);
    }
  };

  const normalizedType = (transaction.type || 'EXPENSE').toUpperCase();
  let prefix = '- ';
  let amountColor = 'text-rose-600 dark:text-rose-400';

  if (normalizedType === 'INCOME') {
    prefix = '+ ';
    amountColor = 'text-emerald-600 dark:text-emerald-400';
  } else if (normalizedType === 'TRANSFER') {
    prefix = '↔ ';
    amountColor = 'text-sky-600 dark:text-sky-400';
  }

  return (
    <div className="bg-white/80 dark:bg-[#141417] backdrop-blur-md border border-slate-200/80 dark:border-zinc-800/80 rounded-2xl p-4 space-y-3 transition-all shadow-md shadow-black/5 max-w-sm text-left select-none">
      {/* Category and Account Pills */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-extrabold bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-zinc-800/80">
            {transaction.category_name}
          </span>
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-bold bg-slate-100/80 dark:bg-zinc-900/60 text-slate-600 dark:text-slate-400 border border-slate-200/60 dark:border-zinc-800/60">
            {transaction.account_name}
          </span>
        </div>
        {isCancelled && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
            <Trash2 className="w-3 h-3 text-slate-600 dark:text-slate-400" />
            Dihapus
          </span>
        )}
      </div>

      {/* Amount and Description */}
      <div>
        <div className={`text-lg sm:text-xl font-extrabold font-mono tabular-nums tracking-tight ${amountColor}`}>
          {prefix}{formatCurrency(transaction.amount)}
        </div>
        <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white mt-1 break-words">
          {transaction.description}
        </p>
      </div>

      {/* Sisa Saldo */}
      {transaction.account_balance_after != null && (
        <div className="text-xs text-slate-600 dark:text-zinc-400 font-medium flex items-center justify-between pt-2 border-t border-slate-200/80 dark:border-zinc-800/80">
          <span>Sisa saldo {transaction.account_name}:</span>
          <span className="font-extrabold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {formatCurrency(transaction.account_balance_after)}
          </span>
        </div>
      )}

      {deleteError && (
        <div
          role="alert"
          className="px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs font-semibold text-rose-700 dark:text-rose-300"
        >
          {deleteError}
        </div>
      )}

      {/* Actions — hard delete always requires explicit confirmation with consequence disclosure */}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {!isCancelled ? (
          confirmingCancel ? (
            <div className="w-full space-y-2 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30">
              <p className="text-xs font-bold text-rose-700 dark:text-rose-300 leading-relaxed">
                Hapus transaksi ini? Saldo rekening akan otomatis dikembalikan.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCancel}
                  disabled={isCanceling}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold min-h-[38px] text-white bg-rose-600 hover:bg-rose-500 active:scale-[0.98] transition-all disabled:opacity-50 disabled:pointer-events-none"
                  aria-label="Ya, Hapus Transaksi"
                >
                  {isCanceling ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Menghapus...</span>
                    </>
                  ) : (
                    <span>Ya, Hapus Transaksi</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmingCancel(false);
                    setDeleteError(null);
                  }}
                  className="inline-flex items-center justify-center px-3 py-1.5 rounded-xl text-xs font-bold min-h-[38px] text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-zinc-800 active:scale-[0.98] transition-all"
                  aria-label="Batal hapus transaksi"
                >
                  <span>Batal</span>
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingCancel(true)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold min-h-[38px] text-rose-700 dark:text-rose-300 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 active:scale-[0.98] transition-all"
              aria-label="Hapus Transaksi"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Hapus Transaksi</span>
            </button>
          )
        ) : null}

        {onViewLedger && (
          <button
            type="button"
            onClick={onViewLedger}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold min-h-[38px] text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 hover:text-slate-900 dark:hover:text-white border border-slate-200/80 dark:border-zinc-800/80 active:scale-[0.98] transition-all ml-auto"
            aria-label="Buka di Riwayat Transaksi"
          >
            <span>Buka di Riwayat Transaksi</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
          </button>
        )}
      </div>
    </div>
  );
};