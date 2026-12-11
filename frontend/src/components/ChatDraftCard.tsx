import React, { useEffect, useState } from 'react';
import { Button, Card, CardBody, CardFooter, CardHeader, Chip } from '@heroui/react';
import { AlertTriangle, Check, X } from 'lucide-react';
import { DraftSummary } from '../types/api';
import { normalizeApiError } from '../utils/errorMessages';

export interface ChatDraftCardProps {
  draft: DraftSummary;
  onConfirm: (draftId: string) => Promise<void> | void;
  onCancel: (draftId: string) => Promise<void> | void;
}

const formatCurrency = (val: number): string =>
  new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(val);

/**
 * AI transaction draft awaiting explicit user confirmation.
 * Balance and ledger are unchanged until the user confirms.
 */
export const ChatDraftCard: React.FC<ChatDraftCardProps> = ({ draft, onConfirm, onCancel }) => {
  const [status, setStatus] = useState(draft.status);
  const [busy, setBusy] = useState<'confirm' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStatus(draft.status);
  }, [draft.status]);

  const run = async (kind: 'confirm' | 'cancel') => {
    if (busy || status !== 'PENDING') return;
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'confirm') {
        await onConfirm(draft.id);
        setStatus('CONFIRMED');
      } else {
        await onCancel(draft.id);
        setStatus('CANCELLED');
      }
    } catch (err) {
      setError(
        normalizeApiError(
          err,
          kind === 'confirm'
            ? 'Draf gagal dikonfirmasi. Periksa koneksi Anda lalu coba lagi.'
            : 'Draf gagal dibatalkan. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setBusy(null);
    }
  };

  const typeLabel =
    draft.type === 'INCOME' ? 'Pemasukan' : draft.type === 'TRANSFER' ? 'Transfer' : 'Pengeluaran';

  return (
    <Card className="max-w-sm text-left shadow-md" aria-label="Draf transaksi menunggu konfirmasi">
      <CardHeader className="flex items-center justify-between gap-2 pb-0">
        <span className="text-xs font-extrabold uppercase tracking-wider">Draf Transaksi</span>
        <Chip
          size="sm"
          variant="flat"
          color={status === 'PENDING' ? 'warning' : status === 'CONFIRMED' ? 'success' : 'default'}
        >
          {status === 'PENDING' ? 'Menunggu konfirmasi' : status === 'CONFIRMED' ? 'Tercatat' : 'Dibatalkan'}
        </Chip>
      </CardHeader>
      <CardBody className="space-y-2">
        <div className="flex flex-wrap gap-1.5">
          <Chip size="sm" variant="flat">{typeLabel}</Chip>
          {draft.category_name && <Chip size="sm" variant="flat">{draft.category_name}</Chip>}
          {draft.account_name && <Chip size="sm" variant="flat">{draft.account_name}</Chip>}
          {draft.to_account_name && <Chip size="sm" variant="flat">ke {draft.to_account_name}</Chip>}
        </div>
        <div className="text-lg font-extrabold font-mono tabular-nums">{formatCurrency(draft.amount)}</div>
        {draft.description && <p className="text-sm font-bold break-words">{draft.description}</p>}
        {status === 'PENDING' && (
          <p className="text-xs text-slate-600 dark:text-zinc-400">
            Saldo dan buku besar belum berubah. Periksa nominal, akun, dan kategori sebelum mengonfirmasi.
          </p>
        )}
        {(draft.warnings ?? []).map((warning) => (
          <p key={warning} className="flex items-start gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{warning}</span>
          </p>
        ))}
        {error && (
          <p role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-300">
            {error}
          </p>
        )}
      </CardBody>
      {status === 'PENDING' && (
        <CardFooter className="flex flex-wrap gap-2 pt-0">
          <Button
            color="success"
            size="sm"
            isLoading={busy === 'confirm'}
            isDisabled={busy !== null}
            startContent={busy === 'confirm' ? undefined : <Check className="w-3.5 h-3.5" />}
            onPress={() => run('confirm')}
            aria-label="Konfirmasi draf transaksi"
          >
            Konfirmasi &amp; Catat
          </Button>
          <Button
            variant="flat"
            size="sm"
            isLoading={busy === 'cancel'}
            isDisabled={busy !== null}
            startContent={busy === 'cancel' ? undefined : <X className="w-3.5 h-3.5" />}
            onPress={() => run('cancel')}
            aria-label="Batalkan draf transaksi"
          >
            Batalkan
          </Button>
        </CardFooter>
      )}
    </Card>
  );
};
