import React, { useState, useEffect, useCallback } from 'react';
import { Loader2, Building2, Wallet, Coins, AlertTriangle, CreditCard } from 'lucide-react';
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button } from '@heroui/react';
import { Account, AccountType } from '../types/api';
import { apiFetch, updateAccount, adjustAccountBalance, deactivateAccount } from '../services/apiClient';
import { formatRupiah } from '../utils/formatters';
import { useToast } from '../context/ToastContext';
import { useHasBeenOpened, useLatchedValue } from '../utils/motion';
import { APP_MODAL_PROPS, mergeModalClassNames } from '../utils/modal';
import { normalizeApiError } from '../utils/errorMessages';

export interface AccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => Promise<void> | void;
  accountToEdit?: Account | null;
}

const ACCOUNT_TYPE_OPTIONS: { type: AccountType; label: string; icon: React.FC<{ className?: string }> }[] = [
  { type: 'BANK', label: 'Bank', icon: Building2 },
  { type: 'EWALLET', label: 'E-Wallet', icon: Wallet },
  { type: 'CASH', label: 'Tunai', icon: Coins },
  { type: 'LIABILITY', label: 'PayLater / Kredit', icon: CreditCard },
];

export const AccountModal: React.FC<AccountModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  accountToEdit = null,
}) => {
  const { showToast } = useToast();
  const hasOpened = useHasBeenOpened(isOpen);
  const activeAccount = useLatchedValue(accountToEdit, isOpen);
  const isEditMode = Boolean(activeAccount);
  const [name, setName] = useState('');
  const [accountType, setAccountType] = useState<AccountType>('BANK');
  const [initialBalance, setInitialBalance] = useState('');
  const [isConfirmingDeactivate, setIsConfirmingDeactivate] = useState(false);
  const [isAdjustingBalance, setIsAdjustingBalance] = useState(false);
  const [actualBalance, setActualBalance] = useState('');
  const [isAdjustSubmitting, setIsAdjustSubmitting] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      if (activeAccount) {
        setName(activeAccount.name || '');
        setAccountType(activeAccount.account_type || 'BANK');
        setInitialBalance('');
      } else {
        setName('');
        setAccountType('BANK');
        setInitialBalance('');
      }
      setIsConfirmingDeactivate(false);
      setIsAdjustingBalance(false);
      setActualBalance('');
      setErrorMsg(null);
    }
  }, [isOpen, activeAccount]);

  const dialogRef = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    node.setAttribute('aria-labelledby', 'account-modal-title');
    const observer = new MutationObserver(() => {
      if (node.getAttribute('aria-labelledby') !== 'account-modal-title') {
        node.setAttribute('aria-labelledby', 'account-modal-title');
      }
    });
    observer.observe(node, { attributes: true, attributeFilter: ['aria-labelledby'] });
  }, []);

  if (!hasOpened) return null;

  const handleClose = () => {
    setErrorMsg(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg('Nama rekening wajib diisi. Masukkan nama rekening Anda lalu coba simpan lagi.');
      return;
    }

    if (!isEditMode) {
      const parsedBalance = parseFloat(initialBalance) || 0;
      if (parsedBalance < 0) {
        setErrorMsg('Saldo awal tidak boleh bernilai negatif. Masukkan angka 0 atau lebih besar.');
        return;
      }
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      if (isEditMode && activeAccount) {
        await updateAccount(activeAccount.id, {
          name: trimmedName,
          account_type: accountType,
        });
      } else {
        const parsedBalance = parseFloat(initialBalance) || 0;
        await apiFetch('/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: trimmedName,
            account_type: accountType,
            initial_balance: parsedBalance,
          }),
        });
      }

      await onSuccess();
      showToast({
        type: 'success',
        message: isEditMode ? 'Perubahan rekening disimpan.' : 'Rekening berhasil ditambahkan.',
      });
      handleClose();
    } catch (err: any) {
      setErrorMsg(
        normalizeApiError(
          err,
          isEditMode
            ? 'Perubahan rekening gagal disimpan karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
            : 'Rekening baru gagal dibuat karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeactivate = async () => {
    if (!activeAccount) return;
    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      await deactivateAccount(activeAccount.id);
      await onSuccess();
      showToast({ type: 'success', message: 'Rekening berhasil dinonaktifkan.' });
      handleClose();
    } catch (err: any) {
      setErrorMsg(
        normalizeApiError(
          err,
          'Rekening gagal dinonaktifkan karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const parsedActualBalance = actualBalance.trim() === '' ? NaN : Number(actualBalance);
  const balanceDifference =
    activeAccount && Number.isFinite(parsedActualBalance)
      ? parsedActualBalance - (activeAccount.current_balance ?? 0)
      : NaN;
  // Arah ledger: pemasukan menaikkan aset tetapi menurunkan saldo utang LIABILITY.
  const isAdjustmentIncome =
    Number.isFinite(balanceDifference) &&
    balanceDifference !== 0 &&
    (balanceDifference > 0) !== (activeAccount?.account_type === 'LIABILITY');
  // Selaras backend: negatif diizinkan (overdraft/kelebihan bayar),
  // sub-sen dan nominal >= 10^13 ditolak.
  const actualBalanceDecimals = actualBalance.trim().split('.')[1]?.length ?? 0;
  const actualBalanceError = !Number.isFinite(parsedActualBalance)
    ? null
    : Math.abs(parsedActualBalance) >= 1e13
      ? 'Saldo sebenarnya terlalu besar. Masukkan nominal di bawah Rp 10.000.000.000.000.'
      : actualBalanceDecimals > 2
        ? 'Saldo sebenarnya maksimal 2 angka desimal. Periksa kembali nominal yang dimasukkan.'
        : null;
  const canSubmitAdjustment =
    Number.isFinite(parsedActualBalance) &&
    !actualBalanceError &&
    balanceDifference !== 0 &&
    !isAdjustSubmitting;

  const handleAdjustBalance = async () => {
    if (!activeAccount || !canSubmitAdjustment) return;
    setIsAdjustSubmitting(true);
    setErrorMsg(null);

    try {
      await adjustAccountBalance(activeAccount.id, {
        actual_balance: actualBalance.trim(),
      });
      await onSuccess();
      showToast({ type: 'success', message: 'Saldo berhasil disesuaikan.' });
      handleClose();
    } catch (err: any) {
      setErrorMsg(
        normalizeApiError(
          err,
          'Saldo gagal disesuaikan karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsAdjustSubmitting(false);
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
        {(_modalClose) => (
          <form
            onSubmit={handleSubmit}
            className="flex flex-col flex-1 min-h-0 overflow-hidden"
            ref={(el) => {
              el?.closest('[role="dialog"]')?.setAttribute('aria-labelledby', 'account-modal-title');
            }}
          >
            <ModalHeader id="account-modal-title">
              <div className="flex items-center justify-between w-full">
                <h3 id="account-modal-title" className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-white">
                  {isEditMode ? 'Ubah Rekening' : 'Tambah Rekening'}
                </h3>
              </div>
            </ModalHeader>
            <ModalBody>
              {errorMsg && (
                <div role="alert" className="p-3.5 bg-rose-500/15 border border-rose-500/30 rounded-2xl text-rose-600 dark:text-rose-300 text-xs font-semibold">
                  {errorMsg}
                </div>
              )}

              <div className="space-y-4">
                <div>
                  <label htmlFor="account-name" className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">
                    Nama Rekening
                  </label>
                  <input
                    id="account-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={
                      accountType === 'LIABILITY'
                        ? 'Contoh: BCA Card, SpayLater, Kredivo'
                        : 'Contoh: BCA Utama, GoPay, Dompet Tunai'
                    }
                    className="w-full bg-slate-50 dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 focus:border-zinc-600 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none transition-all font-medium"
                  />
                </div>

                <div>
                  <span className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">Tipe Rekening</span>
                  <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-zinc-900/60 p-1.5 rounded-2xl border border-slate-200 dark:border-zinc-800/80 text-xs" role="radiogroup" aria-label="Tipe Rekening">
                    {ACCOUNT_TYPE_OPTIONS.map(({ type, label, icon: Icon }) => (
                      <Button
                        key={type}
                        role="radio"
                        onPress={() => setAccountType(type)}
                        aria-checked={accountType === type}
                        className={`flex items-center justify-center gap-1.5 py-2.5 px-2 sm:px-3 rounded-xl text-[11px] sm:text-xs font-extrabold whitespace-nowrap transition-all min-h-[38px] ${
                          accountType === type
                            ? 'bg-teal-600 text-white shadow-md shadow-teal-950/20'
                            : 'text-slate-600 dark:text-slate-400 hover:text-teal-500 bg-transparent'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{label}</span>
                      </Button>
                    ))}
                  </div>
                </div>

                {!activeAccount ? (
                  <div>
                    <label htmlFor="initial-balance" className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">
                      {accountType === 'LIABILITY' ? 'Saldo Tagihan Awal (Rp)' : 'Saldo Awal (Rp)'}
                    </label>
                    <input
                      id="initial-balance"
                      type="number"
                      min="0"
                      step="any"
                      value={initialBalance}
                      onChange={(e) => setInitialBalance(e.target.value)}
                      placeholder={accountType === 'LIABILITY' ? 'Contoh: 750000' : '0'}
                      className="w-full bg-slate-50 dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 focus:border-zinc-600 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none transition-all font-mono font-bold"
                    />
                    {accountType === 'LIABILITY' && (
                      <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400 font-medium">
                        Nominal tagihan atau cicilan berjalan saat ini (Rp)
                      </p>
                    )}
                  </div>
                ) : (
                  <div>
                    <label htmlFor="edit-current-balance" className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">
                      Saldo Saat Ini (Rp)
                    </label>
                    <input
                      id="edit-current-balance"
                      type="text"
                      disabled
                      value={`Rp ${(activeAccount.current_balance ?? 0).toLocaleString('id-ID')}`}
                      className="w-full bg-slate-100 dark:bg-zinc-900/40 border border-slate-200 dark:border-zinc-800/80 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-600 dark:text-slate-400 font-mono font-bold cursor-not-allowed"
                    />
                    <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400 font-medium">
                      Saldo dihitung dari transaksi. Gunakan Sesuaikan Saldo bila berbeda dengan saldo asli.
                    </p>
                    {!isAdjustingBalance ? (
                      <Button
                        variant="light"
                        onPress={() => {
                          setIsAdjustingBalance(true);
                          setIsConfirmingDeactivate(false);
                          setErrorMsg(null);
                        }}
                        className="mt-2 px-3.5 py-2 text-xs font-extrabold text-teal-700 dark:text-teal-300 hover:bg-teal-500/10 rounded-xl transition-colors min-h-[38px]"
                      >
                        Sesuaikan Saldo
                      </Button>
                    ) : (
                      <div className="mt-3 space-y-3 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/40 p-3.5">
                        <div>
                          <label htmlFor="actual-balance" className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">
                            Saldo Sebenarnya (Rp)
                          </label>
                          <input
                            id="actual-balance"
                            type="number"
                            step="any"
                            value={actualBalance}
                            onChange={(e) => setActualBalance(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleAdjustBalance();
                              }
                            }}
                            placeholder="Contoh: 15100000"
                            className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 focus:border-zinc-600 rounded-2xl px-4 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-600 dark:placeholder-slate-400 outline-none transition-all font-mono font-bold"
                          />
                        </div>
                        {actualBalanceError && (
                          <p role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                            {actualBalanceError}
                          </p>
                        )}
                        {Number.isFinite(balanceDifference) && !actualBalanceError && (
                          <p aria-live="polite" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                            {balanceDifference === 0
                              ? 'Saldo sudah sesuai, tidak ada penyesuaian.'
                              : `Akan dicatat ${isAdjustmentIncome ? 'pemasukan' : 'pengeluaran'} ${formatRupiah(Math.abs(balanceDifference))} sebagai Penyesuaian Saldo`}
                          </p>
                        )}
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="light"
                            isDisabled={isAdjustSubmitting}
                            onPress={() => {
                              setIsAdjustingBalance(false);
                              setActualBalance('');
                            }}
                            className="text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-slate-900 min-h-[38px] px-3 rounded-xl"
                          >
                            Batalkan
                          </Button>
                          <Button
                            size="sm"
                            isLoading={isAdjustSubmitting}
                            isDisabled={!canSubmitAdjustment}
                            onPress={handleAdjustBalance}
                            className="bg-teal-600 hover:bg-teal-500 font-extrabold text-xs text-white min-h-[38px] px-3.5 rounded-xl shadow-md"
                          >
                            Simpan Penyesuaian
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {isEditMode && isConfirmingDeactivate && (
                  <div className="p-3.5 bg-rose-500/10 border border-rose-500/30 rounded-2xl text-rose-700 dark:text-rose-300 text-xs space-y-2">
                    <div className="flex items-center gap-2 font-extrabold text-rose-700 dark:text-rose-400">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>Konfirmasi Penonaktifan Rekening</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-300 font-medium">
                      {`Saldo ${formatRupiah(activeAccount?.current_balance ?? 0)} di rekening ${activeAccount?.name ?? ''} tidak akan dihitung lagi di Total Dana dan Saldo Bebas Pakai. Riwayat transaksi tetap tersimpan.`}
                    </p>
                    <div className="flex items-center gap-2 pt-1">
                      <Button
                        size="sm"
                        variant="light"
                        onPress={() => setIsConfirmingDeactivate(false)}
                        className="text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-slate-900 min-h-[38px] px-3 rounded-xl"
                      >
                        Batal
                      </Button>
                      <Button
                        size="sm"
                        color="danger"
                        isLoading={isSubmitting}
                        isDisabled={isSubmitting}
                        onPress={handleDeactivate}
                        className="bg-rose-600 hover:bg-rose-500 font-extrabold text-xs text-white min-h-[38px] px-3.5 rounded-xl shadow-md"
                      >
                        Nonaktifkan Rekening
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </ModalBody>
            <ModalFooter className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                {isEditMode && !isConfirmingDeactivate && (
                  <Button
                    color="danger"
                    variant="light"
                    onPress={() => {
                      setIsConfirmingDeactivate(true);
                      setIsAdjustingBalance(false);
                    }}
                    className="px-3.5 py-2 text-xs font-extrabold text-rose-500 hover:text-rose-600 hover:bg-rose-500/10 rounded-xl transition-colors min-h-[38px]"
                  >
                    Nonaktifkan Rekening
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-2">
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
                  isDisabled={isSubmitting || isAdjustSubmitting}
                  className="bg-teal-600 hover:bg-teal-500 active:bg-teal-700 text-white font-extrabold text-xs sm:text-sm rounded-xl shadow-lg shadow-teal-950/25 px-5 min-h-[38px]"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" data-testid="submit-loading-spinner" />
                      <span>Menyimpan...</span>
                    </>
                  ) : (
                    <span>{isEditMode ? 'Simpan Perubahan' : 'Simpan Rekening'}</span>
                  )}
                </Button>
              </div>
            </ModalFooter>
          </form>
        )}
      </ModalContent>
    </Modal>
  );
};