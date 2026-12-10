import React from 'react';
import { Card, CardBody, Chip, Button } from '@heroui/react';
import { AlertTriangle, Calendar, ShieldCheck } from 'lucide-react';
import { UpcomingBill, Vault } from '../types/api';

interface Props {
  bills?: (UpcomingBill | any)[];
  isLoading?: boolean;
  vaults?: Vault[];
  onDepositVault?: (vault: Vault) => void;
  onPayBillVault?: (vault: Vault) => void;
}

export const UpcomingBillsCard: React.FC<Props> = ({
  bills = [],
  isLoading = false,
  vaults = [],
  onDepositVault,
  onPayBillVault,
}) => {
  if (isLoading) {
    return (
      <div
        data-testid="upcoming-bills-skeleton"
        aria-busy="true"
        className="bg-amber-500/10 dark:bg-amber-950/20 border border-amber-500/30 rounded-3xl p-5 mb-6 animate-pulse select-none"
      >
        <div className="flex items-center justify-between mb-3">
          <div className="h-5 w-64 bg-slate-200 dark:bg-zinc-800 rounded-xl" />
          <div className="h-5 w-32 bg-slate-200 dark:bg-zinc-800 rounded-full" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="h-16 bg-slate-100 dark:bg-zinc-900/60 border border-slate-200 dark:border-zinc-800/80 rounded-2xl" />
          <div className="h-16 bg-slate-100 dark:bg-zinc-900/60 border border-slate-200 dark:border-zinc-800/80 rounded-2xl" />
        </div>
      </div>
    );
  }

  const urgentBills = bills.filter((b) => b.days_until_due <= 7);
  if (urgentBills.length === 0) {
    return (
      <div
        data-testid="upcoming-bills-empty"
        className="w-full h-full bg-white/80 dark:bg-[#141417]/90 backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-6 shadow-lg shadow-black/5 text-slate-900 dark:text-white flex flex-col justify-between"
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-200/60 dark:border-zinc-800/80">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Tagihan Mendatang (H-7)</h3>
          </div>
          <Chip size="sm" variant="flat" color="success" className="text-xs font-medium shrink-0">
            H-7 Bersih
          </Chip>
        </div>
        <div className="py-8 my-auto text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-500 mx-auto mb-3">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">Semua Komitmen Aman</h4>
          <p className="text-xs text-slate-600 dark:text-zinc-400 max-w-xs mx-auto">
            Tidak ada tagihan atau komitmen jatuh tempo dalam 7 hari ke depan.
          </p>
        </div>
        <div className="pt-3 border-t border-slate-200/60 dark:border-zinc-800/80 text-[11px] text-slate-600 dark:text-zinc-400 flex items-center justify-between">
          <span>Status Siklus: Terkendali</span>
          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">Bebas Tunggakan</span>
        </div>
      </div>
    );
  }

  return (
    <div className="mb-6 select-none">
      <Card
        data-testid="upcoming-bills-banner"
        className="bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300 dark:bg-amber-950/40 border-2 rounded-[28px] shadow-xl shadow-amber-500/5 relative overflow-hidden text-left"
      >
        <CardBody className="p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 sm:gap-4 mb-4">
            <div className="flex items-center gap-2">
              <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-800 dark:text-amber-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <h3 className="font-extrabold text-amber-800 dark:text-amber-300 text-xs sm:text-sm uppercase tracking-wide">
                Pengingat Tagihan & Komitmen Mendesak (H-7)
              </h3>
            </div>
            <Chip
              size="sm"
              variant="flat"
              className="border border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-extrabold"
            >
              {urgentBills.length} tagihan butuh perhatian
            </Chip>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {urgentBills.map((bill) => {
              const allocated = bill.allocated_amount ?? bill.current_balance ?? 0;
              const shortage = bill.target_amount - allocated;
              const isUrgent = bill.days_until_due <= 3;
              const targetDate = bill.target_date ?? bill.due_date;
              // Match by vault_id first, fallback to name
              const matchingVault = vaults?.find(
                (v) => (bill.vault_id && v.id === bill.vault_id) || v.name.toLowerCase() === bill.name.toLowerCase()
              );
              return (
                <div
                  key={bill.name}
                  className={`bg-white/80 dark:bg-zinc-900/70 backdrop-blur-md border p-3.5 sm:p-4 rounded-2xl flex items-center justify-between gap-3 shadow-xs transition-all ${
                    isUrgent ? 'border-rose-500/50 shadow-rose-500/5' : 'border-slate-200/80 dark:border-zinc-800/80'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="font-extrabold text-slate-900 dark:text-white text-sm truncate">{bill.name}</p>
                      {isUrgent ? (
                        <span className="inline-flex items-center bg-rose-500/20 text-rose-600 dark:text-rose-300 border border-rose-500/30 text-[10px] font-extrabold px-2 py-0.5 rounded-lg shrink-0">
                          <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse inline-block mr-1.5" />
                          H-{bill.days_until_due}
                        </span>
                      ) : (
                        <span className="inline-flex items-center bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 text-[10px] font-extrabold px-2 py-0.5 rounded-lg shrink-0">
                          H-{bill.days_until_due}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-amber-200/80 font-medium flex items-center gap-1 mt-1">
                      <Calendar className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      Jatuh tempo: <strong className={isUrgent ? 'text-rose-600 dark:text-rose-400 font-extrabold' : 'font-extrabold text-slate-700 dark:text-slate-200'}>{bill.days_until_due} hari lagi</strong>{targetDate ? ` (${targetDate})` : ''}
                    </p>
                  </div>

                  <div className="text-right whitespace-nowrap shrink-0">
                    <span
                      className={`text-xs block font-extrabold font-mono tabular-nums ${
                        shortage > 0 ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {shortage > 0
                        ? `Kurang Rp ${shortage.toLocaleString('id-ID')}`
                        : 'Teralokasi Penuh'}
                    </span>
                    <span className="text-[11px] text-slate-600 dark:text-slate-400 font-mono font-medium tabular-nums block mt-0.5">
                      Target: Rp {bill.target_amount.toLocaleString('id-ID')}
                    </span>
                    <div className="flex items-center gap-1.5 mt-2 justify-end">
                      {onDepositVault && matchingVault && (
                        <Button
                          size="sm"
                          variant="flat"
                          onPress={() => onDepositVault(matchingVault)}
                          aria-label={`Tambah dana ke ${bill.name}`}
                          className="text-[11px] font-bold px-3 rounded-xl bg-teal-500/10 hover:bg-teal-500/20 text-teal-700 dark:text-teal-400 min-h-[38px] active:scale-[0.97] transition-all cursor-pointer"
                        >
                          Tambah Dana
                        </Button>
                      )}
                      {onPayBillVault && matchingVault && (
                        <Button
                          size="sm"
                          variant="solid"
                          onPress={() => onPayBillVault(matchingVault)}
                          aria-label={`Bayar tagihan ${bill.name}`}
                          className="text-[11px] font-extrabold px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white min-h-[38px] shadow-xs active:scale-[0.97] transition-all cursor-pointer"
                        >
                          Bayar
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </CardBody>
      </Card>
    </div>
  );
};