import React, { useState, useEffect } from 'react';
import { Loader2, PiggyBank, Receipt, Lock, Pencil } from 'lucide-react';
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button } from '@heroui/react';
import { Vault, VaultType } from '../types/api';
import { apiFetch, apiClient } from '../services/apiClient';
import { useToast } from '../context/ToastContext';
import { useHasBeenOpened, useLatchedValue } from '../utils/motion';
import { APP_MODAL_PROPS, mergeModalClassNames } from '../utils/modal';
import { normalizeApiError } from '../utils/errorMessages';

export interface VaultModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => Promise<void> | void;
  vault?: Vault | null; // If provided, switches to EDIT mode
  initialVault?: Vault | null;
  mode?: 'create' | 'edit';
}

interface VaultOption {
  type: VaultType;
  label: string;
  icon: React.FC<{ className?: string }>;
}

const VAULT_TYPE_OPTIONS: VaultOption[] = [
  { type: 'FIXED_BILL', label: 'Rencana Tagihan', icon: Receipt },
  { type: 'SAVINGS', label: 'Target Tabungan', icon: PiggyBank },
];

export const VaultModal: React.FC<VaultModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  vault,
  initialVault,
  mode,
}) => {
  const { showToast } = useToast();
  const rawVault = vault ?? initialVault;
  const hasOpened = useHasBeenOpened(isOpen);
  const activeVault = useLatchedValue(rawVault, isOpen);
  const isEdit = mode === 'edit' || Boolean(activeVault);

  const [name, setName] = useState('');
  const [vaultType, setVaultType] = useState<VaultType>('FIXED_BILL');
  const [targetAmount, setTargetAmount] = useState('');
  const [allocatedAmount, setAllocatedAmount] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [isLocked, setIsLocked] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (isEdit && activeVault) {
      setName(activeVault.name || '');
      setVaultType(activeVault.vault_type || 'FIXED_BILL');
      setTargetAmount(activeVault.target_amount !== undefined ? activeVault.target_amount.toString() : '');
      setAllocatedAmount(activeVault.allocated_amount !== undefined ? activeVault.allocated_amount.toString() : '');
      setTargetDate(activeVault.target_date || '');
      setIsLocked(Boolean(activeVault.is_locked));
      setErrorMsg(null);
    } else if (!isEdit) {
      setName('');
      setVaultType('FIXED_BILL');
      setTargetAmount('');
      setAllocatedAmount('');
      setTargetDate('');
      setIsLocked(false);
      setErrorMsg(null);
    }
  }, [isEdit, activeVault, isOpen]);

  const titleId = isEdit ? 'edit-vault-modal-title' : 'vault-modal-title';

  const dialogRef = React.useCallback((node: HTMLElement | null) => {
    if (!node) return;
    node.setAttribute('aria-labelledby', titleId);
    const observer = new MutationObserver(() => {
      if (node.getAttribute('aria-labelledby') !== titleId) {
        node.setAttribute('aria-labelledby', titleId);
      }
    });
    observer.observe(node, { attributes: true, attributeFilter: ['aria-labelledby'] });
  }, [titleId]);

  if (!hasOpened || (isEdit && ((isOpen && !rawVault) || !activeVault))) return null;

  const handleClose = () => {
    setErrorMsg(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg('Nama Pos Dana wajib diisi. Masukkan nama Pos Dana Anda lalu coba lagi.');
      return;
    }

    const parsedTarget = parseFloat(targetAmount);
    if (isNaN(parsedTarget) || parsedTarget <= 0) {
      setErrorMsg('Target harus lebih besar dari 0. Masukkan nominal target yang sesuai.');
      return;
    }

    const parsedAllocated =
      allocatedAmount.trim() === ''
        ? 0
        : parseFloat(allocatedAmount);

    if (isNaN(parsedAllocated) || parsedAllocated < 0) {
      setErrorMsg('Nominal terkumpul tidak boleh bernilai negatif. Masukkan angka 0 atau lebih besar.');
      return;
    }

    // Guard: Locked vaults cannot decrease allocated amount
    if (isEdit && activeVault?.is_locked && parsedAllocated < activeVault.allocated_amount) {
      setErrorMsg('Dana pada Pos Dana terkunci tidak boleh dikurangi di bawah jumlah saat ini.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      if (isEdit && activeVault) {
        await apiClient.updateVault(activeVault.id, {
          name: trimmedName,
          target_amount: parsedTarget,
          allocated_amount: parsedAllocated,
          target_date: targetDate.trim() ? targetDate.trim() : null,
        });
      } else {
        await apiFetch('/vaults', {
          method: 'POST',
          body: JSON.stringify({
            name: trimmedName,
            vault_type: vaultType,
            target_amount: parsedTarget,
            allocated_amount: parsedAllocated,
            target_date: targetDate.trim() ? targetDate.trim() : null,
            is_locked: isLocked,
          }),
        });
      }

      await onSuccess();
      showToast({
        type: 'success',
        message: isEdit ? 'Perubahan Pos Dana disimpan.' : 'Pos Dana berhasil dibuat.',
      });
      handleClose();
    } catch (err: any) {
      setErrorMsg(
        normalizeApiError(
          err,
          isEdit
            ? 'Perubahan Pos Dana gagal disimpan karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
            : 'Pos Dana baru gagal disimpan karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      ref={dialogRef}
      isOpen={isOpen}
      onClose={handleClose}
      {...APP_MODAL_PROPS}
      classNames={mergeModalClassNames({
        base: 'bg-white dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 text-slate-900 dark:text-white rounded-[28px] shadow-2xl shadow-black/10 text-left select-none',
      })}
    >
      <ModalContent>
        {() => (
          <form
            onSubmit={handleSubmit}
            noValidate
            className="flex flex-col flex-1 min-h-0 overflow-hidden"
            ref={(el) => {
              el?.closest('[role="dialog"]')?.setAttribute('aria-labelledby', titleId);
            }}
          >
            <ModalHeader>
              <div className="flex items-center justify-between w-full">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-2xl bg-teal-500/10 border border-teal-500/30 flex items-center justify-center text-teal-600 dark:text-teal-400">
                    {isEdit ? (
                      <Pencil className="w-4 h-4" />
                    ) : vaultType === 'SAVINGS' ? (
                      <PiggyBank className="w-4 h-4" />
                    ) : (
                      <Receipt className="w-4 h-4" />
                    )}
                  </div>
                  <h3 id={titleId} className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-white">
                    {isEdit ? 'Ubah Pos Dana' : 'Tambah Pos Dana Baru'}
                  </h3>
                </div>
              </div>
            </ModalHeader>

            <ModalBody>
              {isEdit && activeVault?.is_locked && (
                <div className="flex items-center gap-2.5 p-3.5 bg-amber-500/15 border border-amber-500/30 rounded-2xl text-amber-800 dark:text-amber-300 text-xs font-semibold">
                  <Lock className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>
                    Pos Dana ini sedang terkunci. Anda dapat menambah dana, namun tidak dapat menguranginya di bawah jumlah saat ini.
                  </span>
                </div>
              )}

              {errorMsg && (
                <div role="alert" className="p-3.5 bg-rose-500/15 border border-rose-500/30 rounded-2xl text-rose-700 dark:text-rose-300 text-xs font-semibold">
                  {errorMsg}
                </div>
              )}

              <div className="space-y-4">
                <div>
                  <label htmlFor="vault-name" className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">
                    Nama Pos Dana
                  </label>
                  <input
                    id="vault-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Contoh: Sewa Kos, Listrik PLN, Tabungan Darurat"
                    className="w-full bg-slate-50 dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 focus:border-zinc-600 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none transition-all font-medium"
                  />
                </div>

                {!isEdit && (
                  <div>
                    <span className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">Tipe Pos Dana</span>
                    <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-zinc-900/60 p-1.5 rounded-2xl border border-slate-200 dark:border-zinc-800/80 text-xs" role="radiogroup" aria-label="Tipe Pos">
                      {VAULT_TYPE_OPTIONS.map(({ type, label, icon: Icon }) => (
                        <Button
                          key={type}
                          role="radio"
                          onPress={() => setVaultType(type)}
                          aria-checked={vaultType === type}
                          className={`flex items-center justify-center gap-2 py-2 rounded-xl font-extrabold transition-all min-h-[38px] active:scale-[0.97] cursor-pointer ${
                            vaultType === type
                              ? 'bg-teal-600 text-white shadow-md shadow-teal-950/20'
                              : 'text-slate-600 dark:text-slate-400 hover:text-teal-600 bg-transparent'
                          }`}
                        >
                          <Icon className="w-4 h-4" />
                          <span>{label}</span>
                        </Button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="target-amount" className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">
                      Target (Rp)
                    </label>
                    <input
                      id="target-amount"
                      type="number"
                      min="0"
                      step="any"
                      required
                      value={targetAmount}
                      onChange={(e) => setTargetAmount(e.target.value)}
                      placeholder="0"
                      className="w-full bg-slate-50 dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 focus:border-zinc-600 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none transition-all font-mono font-bold"
                    />
                  </div>

                  <div>
                    <label htmlFor="allocated-amount" className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">
                      Terkumpul (Rp)
                    </label>
                    <input
                      id="allocated-amount"
                      type="number"
                      min="0"
                      step="any"
                      value={allocatedAmount}
                      onChange={(e) => setAllocatedAmount(e.target.value)}
                      placeholder="0"
                      className="w-full bg-slate-50 dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 focus:border-zinc-600 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none transition-all font-mono font-bold"
                    />
                    <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400 font-medium">
                      Kosongkan jika belum ada dana disisihkan (Rp 0).
                    </p>
                  </div>
                </div>

                <div>
                  <label htmlFor="target-date" className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">
                    {vaultType === 'SAVINGS' ? 'Tanggal Target' : 'Tanggal Jatuh Tempo'}
                  </label>
                  <input
                    id="target-date"
                    type="date"
                    value={targetDate}
                    onChange={(e) => setTargetDate(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 focus:border-zinc-600 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white outline-none font-medium transition-all"
                  />
                </div>

                {!isEdit && (
                  <div className="flex items-center justify-between p-3.5 bg-slate-50 dark:bg-zinc-900/60 rounded-2xl border border-slate-200 dark:border-zinc-800/80">
                    <div className="flex items-center gap-2.5">
                      <Lock className={`w-4 h-4 ${isLocked ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-400'}`} />
                      <div>
                        <label htmlFor="is_locked_toggle" className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white cursor-pointer">
                          Kunci Dana Pos
                        </label>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 font-medium">Cegah pengurangan dana secara tidak sengaja</p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      id="is_locked_toggle"
                      checked={isLocked}
                      onChange={(e) => setIsLocked(e.target.checked)}
                      className="w-4 h-4 rounded text-emerald-500 focus:ring-emerald-500 bg-slate-200 dark:bg-slate-800 border-slate-300 dark:border-slate-700 cursor-pointer accent-emerald-500"
                    />
                  </div>
                )}
              </div>
            </ModalBody>

            <ModalFooter className="flex items-center justify-end gap-2">
              <Button
                variant="light"
                onPress={handleClose}
                className="px-4 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-xl transition-colors min-h-[38px]"
              >
                Batal
              </Button>
              <Button
                type="submit"
                isLoading={isSubmitting}
                isDisabled={isSubmitting}
                className="bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white font-extrabold text-xs sm:text-sm rounded-xl shadow-lg shadow-teal-950/25 px-5 min-h-[38px] active:scale-[0.97] transition-all cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <Loader2
                      className="w-4 h-4 animate-spin"
                      data-testid={isEdit ? 'edit-submit-loading-spinner' : 'submit-loading-spinner'}
                    />
                    <span>Menyimpan...</span>
                  </>
                ) : (
                  <span>{isEdit ? 'Simpan Perubahan' : 'Simpan Pos Dana'}</span>
                )}
              </Button>
            </ModalFooter>
          </form>
        )}
      </ModalContent>
    </Modal>
  );
};