import React, { useState, useEffect } from 'react';
import { Loader2, CheckCircle2, AlertTriangle, Calculator, TrendingDown } from 'lucide-react';
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button } from '@heroui/react';
import { apiFetch } from '../services/apiClient';
import { useHasBeenOpened } from '../utils/motion';
import { APP_MODAL_PROPS, mergeModalClassNames } from '../utils/modal';
import { normalizeApiError } from '../utils/errorMessages';

export interface SimulatePurchaseResponse {
  current_daily_runway: number;
  projected_daily_runway: number;
  daily_drop_amount: number;
  is_safe: boolean;
  advice: string;
}

export interface SimulatePurchaseModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SimulatePurchaseModal: React.FC<SimulatePurchaseModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [plannedAmount, setPlannedAmount] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<SimulatePurchaseResponse | null>(null);

  const dialogRef = React.useCallback((node: HTMLElement | null) => {
    if (!node) return;
    node.setAttribute('aria-labelledby', 'simulate-modal-title');
    const observer = new MutationObserver(() => {
      if (node.getAttribute('aria-labelledby') !== 'simulate-modal-title') {
        node.setAttribute('aria-labelledby', 'simulate-modal-title');
      }
    });
    observer.observe(node, { attributes: true, attributeFilter: ['aria-labelledby'] });
  }, []);

  const resetState = () => {
    setPlannedAmount('');
    setErrorMsg(null);
    setResult(null);
    setIsLoading(false);
  };

  useEffect(() => {
    if (isOpen) {
      resetState();
    }
  }, [isOpen]);

  const hasOpened = useHasBeenOpened(isOpen);

  if (!hasOpened) return null;

  const handleClose = () => {
    setErrorMsg(null);
    onClose();
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedAmount = parseFloat(plannedAmount);

    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      setErrorMsg('Nominal belanja harus lebih besar dari 0. Masukkan nominal rencana belanja Anda lalu coba lagi.');
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);

    try {
      const data = await apiFetch<SimulatePurchaseResponse>('/dashboard/simulate-purchase', {
        method: 'POST',
        body: JSON.stringify({ planned_amount: parsedAmount }),
      });
      setResult(data);
    } catch (err: any) {
      setErrorMsg(
        normalizeApiError(
          err,
          'Simulasi rencana belanja gagal diproses karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      ref={dialogRef}
      isOpen={isOpen}
      onClose={handleClose}
      size="lg"
      {...APP_MODAL_PROPS}
      classNames={mergeModalClassNames({
        base: 'bg-white dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 text-slate-900 dark:text-white rounded-[28px] shadow-2xl shadow-black/10 text-left select-none',
      })}
    >
      <ModalContent>
        {() => (
          <form
            onSubmit={handleSimulate}
            noValidate
            className="flex flex-col flex-1 min-h-0 overflow-hidden"
            ref={(el) => {
              el?.closest('[role="dialog"]')?.setAttribute('aria-labelledby', 'simulate-modal-title');
            }}
          >
            <ModalHeader className="pb-4 border-b border-slate-200/80 dark:border-zinc-800/80">
              <div className="flex items-center justify-between w-full pr-6">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl text-emerald-500 shadow-xs">
                    <Calculator className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 id="simulate-modal-title" className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-white">
                      Simulasi Rencana Belanja
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
                      Simulasi Dampak Belanja terhadap Batas Aman Harian Anda
                    </p>
                  </div>
                </div>
              </div>
            </ModalHeader>

            <ModalBody className="py-6 overflow-y-auto">
              {errorMsg && (
                <div role="alert" className="p-3.5 bg-rose-500/15 border border-rose-500/30 rounded-2xl text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div className="space-y-4">
                <div>
                  <label htmlFor="planned-amount" className="block text-xs font-extrabold text-slate-600 dark:text-slate-300 mb-1.5">
                    Nominal Rencana Belanja (Rp)
                  </label>
                  <div className="relative">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-600 dark:text-slate-400 text-sm font-bold font-mono">
                      Rp
                    </span>
                    <input
                      id="planned-amount"
                      type="number"
                      min="1"
                      step="any"
                      required
                      value={plannedAmount}
                      onChange={(e) => setPlannedAmount(e.target.value)}
                      placeholder="Contoh: 500000"
                      className="w-full bg-slate-50 dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 focus:border-zinc-600 rounded-2xl pl-11 pr-4 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 outline-none transition-all font-mono font-bold"
                    />
                  </div>
                </div>

                <Button
                  type="submit"
                  isLoading={isLoading}
                  className="w-full bg-gradient-to-r from-[#0F766E] to-[#10B981] hover:from-[#0F766E]/90 hover:to-[#10B981]/90 disabled:opacity-50 text-white font-extrabold py-3 px-4 rounded-xl text-xs sm:text-sm transition-all shadow-lg shadow-emerald-900/25 flex items-center justify-center gap-2 active:scale-[0.99] min-h-[44px]"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Mensimulasikan Dampak...</span>
                    </>
                  ) : (
                    <>
                      <Calculator className="w-4 h-4" />
                      <span>Hitung Dampak Belanja</span>
                    </>
                  )}
                </Button>
              </div>

              {result && (
                <div className="mt-6 pt-5 border-t border-slate-200/80 dark:border-zinc-800/80 space-y-4">
                  <h4 className="text-xs uppercase tracking-wider font-extrabold text-slate-600 dark:text-slate-400">
                    Hasil Proyeksi Batas Aman Harian
                  </h4>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="bg-slate-50 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 p-3.5 rounded-2xl">
                      <span className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">Batas Aman Saat Ini</span>
                      <p className="text-sm font-extrabold text-slate-900 dark:text-white font-mono tabular-nums">
                        Rp {result.current_daily_runway.toLocaleString('id-ID')}
                      </p>
                      <span className="text-[10px] text-slate-600 dark:text-slate-400 font-medium">/ hari</span>
                    </div>

                    <div className="bg-slate-50 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 p-3.5 rounded-2xl">
                      <span className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">Proyeksi Setelah Belanja</span>
                      <p
                        className={`text-sm font-extrabold font-mono tabular-nums ${
                          result.is_safe ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        Rp {result.projected_daily_runway.toLocaleString('id-ID')}
                      </p>
                      <span className="text-[10px] text-slate-600 dark:text-slate-400 font-medium">/ hari</span>
                    </div>

                    <div className="bg-slate-50 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 p-3.5 rounded-2xl">
                      <span className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">Penurunan Batas Harian</span>
                      <p className="text-sm font-extrabold text-amber-700 dark:text-amber-400 font-mono tabular-nums">
                        -Rp {result.daily_drop_amount.toLocaleString('id-ID')}/hari
                      </p>
                      <span className="text-[10px] text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1 mt-0.5">
                        <TrendingDown className="w-3 text-amber-600 dark:text-amber-400" /> berkurang
                      </span>
                    </div>
                  </div>

                  <div
                    role="alert"
                    className={`p-4 rounded-2xl border flex items-start gap-3 transition-colors ${
                      result.is_safe
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
                        : 'bg-rose-500/15 border-rose-500/30 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {result.is_safe ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    )}
                    <div className="text-xs leading-relaxed">
                      <p className="font-extrabold mb-1">
                        {result.is_safe ? 'Kalkulasi Aman' : 'Peringatan Risiko Pengeluaran'}
                      </p>
                      <p className="font-medium text-slate-700 dark:text-slate-200">{result.advice}</p>
                    </div>
                  </div>
                </div>
              )}
            </ModalBody>

            <ModalFooter className="flex items-center justify-end border-t border-slate-200/80 dark:border-zinc-800/80">
              <Button
                type="button"
                variant="light"
                onPress={handleClose}
                className="min-h-[38px] px-4 text-xs font-bold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-xl"
              >
                Tutup
              </Button>
            </ModalFooter>
          </form>
        )}
      </ModalContent>
    </Modal>
  );
};