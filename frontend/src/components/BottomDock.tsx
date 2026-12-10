import React from 'react';
import { Button } from '@heroui/react';
import { LayoutDashboard, ReceiptText, ShieldCheck, Settings, Sparkles } from 'lucide-react';

export interface BottomDockProps {
  activeView: 'overview' | 'ledger' | 'vaults' | 'chat' | 'settings';
  onViewChange: (view: 'overview' | 'ledger' | 'vaults' | 'chat' | 'settings') => void;
  upcomingBillsCount?: number;
  onQuickCapturePress?: () => void;
  isSettingsOpen?: boolean;
}

export const BottomDock: React.FC<BottomDockProps> = ({
  activeView,
  onViewChange,
  upcomingBillsCount,
  onQuickCapturePress,
  isSettingsOpen = false,
}) => {
  const isOverviewActive = !isSettingsOpen && activeView === 'overview';
  const isLedgerActive = !isSettingsOpen && activeView === 'ledger';
  const isVaultsActive = !isSettingsOpen && activeView === 'vaults';
  const isSettingsActive = isSettingsOpen || activeView === 'settings';

  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 z-50 backdrop-blur-2xl bg-white/80 dark:bg-[#141417]/90 border-t border-slate-200/80 dark:border-zinc-800/80 h-16 px-2 sm:px-4 flex items-center justify-between shadow-lg"
      aria-label="Navigasi Bawah"
    >
      <Button
        variant="light"
        onPress={() => onViewChange('overview')}
        aria-label="Ringkasan"
        aria-current={isOverviewActive ? 'page' : undefined}
        className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] h-auto p-1 gap-1 bg-transparent rounded-xl active:scale-90 transition-all ${
          isOverviewActive
            ? 'text-[#10B981] font-extrabold scale-105'
            : 'text-slate-600 dark:text-zinc-400 hover:text-[#10B981]'
        }`}
      >
        <LayoutDashboard className="w-5 h-5" />
        <span className="text-[10px]">Ringkasan</span>
      </Button>

      <Button
        variant="light"
        onPress={() => onViewChange('ledger')}
        aria-label="Riwayat Transaksi"
        aria-current={isLedgerActive ? 'page' : undefined}
        className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] h-auto p-1 gap-1 bg-transparent rounded-xl active:scale-90 transition-all ${
          isLedgerActive
            ? 'text-[#10B981] font-extrabold scale-105'
            : 'text-slate-600 dark:text-zinc-400 hover:text-[#10B981]'
        }`}
      >
        <ReceiptText className="w-5 h-5" />
        <span className="text-[10px] leading-tight">Riwayat Transaksi</span>
      </Button>

      {/* Elevated center Asisten AI floating button */}
      <div className="relative -top-3">
        <Button
          isIconOnly
          onPress={() => {
            if (onQuickCapturePress) {
              onQuickCapturePress();
            } else {
              onViewChange('chat');
            }
          }}
          aria-label="Asisten AI"
          className="w-13 h-13 min-w-[50px] min-h-[50px] rounded-2xl bg-gradient-to-tr from-teal-700 to-emerald-500 hover:from-teal-700/90 hover:to-emerald-500/90 text-white shadow-xl shadow-emerald-900/30 active:scale-95 transition-all flex items-center justify-center border-2 border-white dark:border-[#141417]"
        >
          <Sparkles className="w-6 h-6" />
        </Button>
      </div>

      <Button
        variant="light"
        onPress={() => onViewChange('vaults')}
        aria-label="Pos Dana: Tagihan & Tabungan"
        aria-current={isVaultsActive ? 'page' : undefined}
        className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] h-auto p-1 gap-1 bg-transparent rounded-xl active:scale-90 transition-all ${
          isVaultsActive
            ? 'text-[#10B981] font-extrabold scale-105'
            : 'text-slate-600 dark:text-zinc-400 hover:text-[#10B981]'
        }`}
      >
        <div className="relative">
          <ShieldCheck className="w-5 h-5" />
          {upcomingBillsCount !== undefined && upcomingBillsCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-400 ring-2 ring-white dark:ring-[#141417]" />
          )}
        </div>
        <span className="text-[10px]">Pos Dana</span>
      </Button>

      <Button
        variant="light"
        onPress={() => onViewChange('settings')}
        aria-label="Pengaturan"
        aria-current={isSettingsActive ? 'page' : undefined}
        className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] h-auto p-1 gap-1 bg-transparent rounded-xl active:scale-90 transition-all ${
          isSettingsActive
            ? 'text-[#10B981] font-extrabold scale-105'
            : 'text-slate-600 dark:text-zinc-400 hover:text-[#10B981]'
        }`}
      >
        <Settings className="w-5 h-5" />
        <span className="text-[10px]">Pengaturan</span>
      </Button>
    </nav>
  );
};
