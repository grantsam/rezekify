import React, { useState, useEffect, useRef } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Select,
  SelectItem,
} from '@heroui/react';
import { PiggyBank, Loader2, AlertCircle } from 'lucide-react';
import { Account, Vault } from '../types/api';
import { depositVault } from '../services/apiClient';
import { useToast } from '../context/ToastContext';
import { formatRupiah } from '../utils/formatters';
import { useHasBeenOpened, useLatchedValue } from '../utils/motion';
import { APP_MODAL_PROPS, mergeModalClassNames } from '../utils/modal';
import { normalizeApiError } from '../utils/errorMessages';

export interface DepositVaultModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => Promise<void> | void;
  vault: Vault | null;
  accounts: Account[];
}

const QUICK_CHIPS = [
  { label: '+50rb', amount: 50000 },
  { label: '+100rb', amount: 100000 },
  { label: '+250rb', amount: 250000 },
  { label: '+500rb', amount: 500000 },
];

export const DepositVaultModal: React.FC<DepositVaultModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  vault,
  accounts,
}) => {
  const { showToast } = useToast();
  const [amountStr, setAmountStr] = useState<string>('');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const titleId = 'deposit-vault-modal-title';

  const hasOpened = useHasBeenOpened(isOpen);
  const activeVault = useLatchedValue(vault, isOpen);

  useEffect(() => {
    if (isOpen && activeVault) {
      setAmountStr('');
      setSelectedAccountId('');
      setErrorMessage(null);
      const timer = setTimeout(() => {
        const dialog = formRef.current?.closest('[role="dialog"]') || document.querySelector('[role="dialog"]');
        if (dialog) {
          dialog.setAttribute('aria-labelledby', titleId);
        }
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [isOpen, activeVault]);

  if (!hasOpened || (isOpen && !vault) || !activeVault) return null;

  const currentAllocated = activeVault.allocated_amount || 0;
  const target = activeVault.target_amount || 0;
  const depositNum = parseFloat(amountStr) || 0;
  const projectedAllocated = currentAllocated + depositNum;
  const projectedPct = target > 0 ? Math.min(100, Math.round((projectedAllocated / target) * 100)) : 100;

  const handleAddChip = (chipAmount: number) => {
    const current = parseFloat(amountStr) || 0;
    setAmountStr((current + chipAmount).toString());
    setErrorMessage(null);
  };

  const handleClose = () => {
    setErrorMessage(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (depositNum <= 0) {
      setErrorMessage('Nominal tambahan harus lebih besar dari 0.');
      return;
    }

    try {
      setIsSubmitting(true);
      setErrorMessage(null);
      // ponytail: direct payload pass-through without multi-currency convert; add FX conversion when multi-currency accounts are supported.
      await depositVault(activeVault.id, {
        amount: depositNum,
        source_account_id: selectedAccountId || null,
      });
      await onSuccess();
      showToast({ type: 'success', message: 'Alokasi dana ke Pos Dana berhasil disimpan.' });
      handleClose();
    } catch (err: any) {
      setErrorMessage(
        normalizeApiError(
          err,
          'Alokasi dana ke Pos Dana gagal disimpan karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      {...APP_MODAL_PROPS}
      classNames={mergeModalClassNames({
        base: 'bg-white dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[32px] shadow-2xl p-6 max-w-md text-slate-900 dark:text-zinc-100',
      })}
    >
      <ModalContent>
        {() => (
          <form
            ref={(el) => {
              formRef.current = el;
              el?.closest('[role="dialog"]')?.setAttribute('aria-labelledby', titleId);
            }}
            onSubmit={handleSubmit}
            className="flex flex-col flex-1 min-h-0 overflow-hidden space-y-5"
          >
            <ModalHeader className="p-0 flex items-center gap-3 pr-12">
              <div className="w-10 h-10 shrink-0 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <PiggyBank className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 id={titleId} className="text-base font-extrabold text-slate-900 dark:text-white">
                  Tambah Dana ke {activeVault.name}
                </h2>
                <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
                  Terkumpul saat ini: {formatRupiah(currentAllocated)} / {formatRupiah(target)}
                </p>
              </div>
            </ModalHeader>

            <ModalBody className="p-0 space-y-4">
              {errorMessage && (
                <div
                  role="alert"
                  className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-600 dark:text-rose-300 font-medium"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
              )}

              {/* Nominal Input */}
              <div className="space-y-1.5">
                <label
                  htmlFor="deposit-amount-input"
                  className="text-xs font-bold text-slate-700 dark:text-zinc-300"
                >
                  Nominal Tambahan
                </label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-600 dark:text-zinc-400">
                    Rp
                  </span>
                  <input
                    id="deposit-amount-input"
                    type="number"
                    min="1"
                    step="any"
                    required
                    placeholder="0"
                    value={amountStr}
                    onChange={(e) => {
                      setAmountStr(e.target.value);
                      setErrorMessage(null);
                    }}
                    className="w-full pl-12 pr-4 py-2.5 rounded-2xl bg-slate-100 dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800 text-sm font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/50 min-h-[42px]"
                  />
                </div>
              </div>

              {/* Quick Chips */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {QUICK_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => handleAddChip(chip.amount)}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-extrabold bg-slate-100 dark:bg-zinc-800/80 hover:bg-emerald-500/15 text-slate-700 dark:text-zinc-300 hover:text-emerald-500 border border-slate-200 dark:border-zinc-700/80 transition-all min-h-[38px] flex items-center justify-center cursor-pointer select-none"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              {/* Account Selector (Optional verification) */}
              <div className="space-y-1.5">
                <label
                  htmlFor="source-account-select"
                  className="text-xs font-bold text-slate-700 dark:text-zinc-300"
                >
                  Kurangi dari Rekening (Opsional)
                </label>
                <Select
                  id="source-account-select"
                  name="source_account_id"
                  role="combobox"
                  aria-label="Kurangi dari Rekening"
                  placeholder="Tidak memotong rekening"
                  selectedKeys={selectedAccountId ? [selectedAccountId] : ['none']}
                  onSelectionChange={(keys) => {
                    const selected = Array.from(keys)[0] as string;
                    setSelectedAccountId(selected === 'none' ? '' : (selected || ''));
                  }}
                  onChange={(e) => {
                    setSelectedAccountId(e.target.value === 'none' ? '' : (e.target.value || ''));
                  }}
                  disallowEmptySelection
                  className="w-full"
                  classNames={{
                    trigger:
                      'bg-slate-50 dark:bg-zinc-900/90 border border-slate-200/80 dark:border-zinc-800 text-slate-900 dark:text-white text-xs font-semibold rounded-2xl min-h-[42px]',
                    popoverContent:
                      'bg-white dark:bg-[#141417] border border-slate-200 dark:border-zinc-800/80 text-slate-900 dark:text-white',
                    value: 'text-slate-900 dark:text-white text-xs font-semibold',
                  }}
                >
                  {[
                    <SelectItem key="none" textValue="Tidak memotong rekening" className="text-slate-600 dark:text-slate-400 font-medium">
                      Tidak memotong rekening
                    </SelectItem>,
                    ...accounts
                      .filter((a) => a.is_active)
                      .map((acc) => (
                        <SelectItem
                          key={acc.id}
                          textValue={`${acc.name} (Saldo: ${formatRupiah(acc.current_balance)})`}
                          className="text-slate-700 dark:text-slate-200 hover:bg-zinc-800/50 font-medium"
                        >
                          {acc.name} (Saldo: {formatRupiah(acc.current_balance)})
                        </SelectItem>
                      )),
                  ]}
                </Select>
              </div>

              {/* Projection Card */}
              <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-xs space-y-1.5">
                <div className="flex items-center justify-between font-bold text-slate-700 dark:text-zinc-300">
                  <span>Proyeksi Terkumpul:</span>
                  <span className="font-mono text-emerald-600 dark:text-emerald-400">
                    {formatRupiah(projectedAllocated)} ({projectedPct}%)
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-zinc-400 leading-relaxed font-medium">
                  Saldo rekening yang dipilih langsung berkurang, lalu dana dikunci agar Batas Aman Harian Anda tetap terlindungi.
                </p>
              </div>
            </ModalBody>

            <ModalFooter className="p-0 pt-2 flex items-center justify-end gap-3">
              <Button
                type="button"
                variant="light"
                size="sm"
                onPress={handleClose}
                isDisabled={isSubmitting}
                className="text-xs font-bold text-slate-600 dark:text-zinc-400 min-h-[38px] rounded-xl"
              >
                Batal
              </Button>
              <Button
                type="submit"
                size="sm"
                isDisabled={isSubmitting || depositNum <= 0}
                className="bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs min-h-[42px] px-5 rounded-2xl shadow-lg shadow-emerald-950/30 transition-colors"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Simpan Alokasi'}
              </Button>
            </ModalFooter>
          </form>
        )}
      </ModalContent>
    </Modal>
  );
};
