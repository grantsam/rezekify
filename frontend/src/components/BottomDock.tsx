import React from 'react';
import { Button } from '@heroui/react';
import { LayoutDashboard, ReceiptText, ShieldCheck, Settings, Sparkles } from 'lucide-react';

export interface BottomDockProps {
  activeView: 'overview' | 'ledger' | 'vaults' | 'chat' | 'settings';
  onViewChange: (view: 'overview' | 'ledger' | 'vaults' | 'chat' | 'settings') => void;
  upcomingBillsCount?: number;
  onQuickCapturePress?: () => void;
}

export const BottomDock: React.FC<BottomDockProps> = ({
  activeView,
  onViewChange,
  upcomingBillsCount,
  onQuickCapturePress,
}) => {
  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 z-50 backdrop-blur-2xl bg-white/80 dark:bg-[#141417]/90 border-t border-slate-200/80 dark:border-zinc-800/80 h-16 px-4 flex items-center justify-between shadow-lg"
      aria-label="Navigasi Bawah"
    >
      <Button
        variant="light"
        onPress={() => onViewChange('overview')}
        aria-label="Ringkasan"
        className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] h-auto p-1 gap-1 bg-transparent rounded-xl active:scale-90 transition-all ${
          activeView === 'overview'
            ? 'text-[#10B981] font-extrabold scale-105'
            : 'text-slate-500 dark:text-zinc-400 hover:text-[#10B981]'
        }`}
      >
        <LayoutDashboard className="w-5 h-5" />
        <span className="text-[10px]">Ringkasan</span>
      </Button>

      <Button
        variant="light"
        onPress={() => onViewChange('ledger')}
        aria-label="Buku Besar"
        className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] h-auto p-1 gap-1 bg-transparent rounded-xl active:scale-90 transition-all ${
          activeView === 'ledger'
            ? 'text-[#10B981] font-extrabold scale-105'
            : 'text-slate-500 dark:text-zinc-400 hover:text-[#10B981]'
        }`}
      >
        <ReceiptText className="w-5 h-5" />
        <span className="text-[10px]">Buku Besar</span>
      </Button>

      {/* Elevated center AI Copilot floating button */}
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
          aria-label="Asisten AI (AI Copilot)"
          className="w-13 h-13 min-w-[50px] min-h-[50px] rounded-2xl bg-gradient-to-tr from-teal-700 to-emerald-500 hover:from-teal-700/90 hover:to-emerald-500/90 text-white shadow-xl shadow-emerald-900/30 active:scale-95 transition-all flex items-center justify-center border-2 border-white dark:border-[#141417]"
        >
          <Sparkles className="w-6 h-6" />
        </Button>
      </div>

      <Button
        variant="light"
        onPress={() => onViewChange('vaults')}
        aria-label="Tagihan & Tabungan (Vaults)"
        className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] h-auto p-1 gap-1 bg-transparent rounded-xl active:scale-90 transition-all ${
          activeView === 'vaults'
            ? 'text-[#10B981] font-extrabold scale-105'
            : 'text-slate-500 dark:text-zinc-400 hover:text-[#10B981]'
        }`}
      >
        <div className="relative">
          <ShieldCheck className="w-5 h-5" />
          {upcomingBillsCount !== undefined && upcomingBillsCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-400 ring-2 ring-white dark:ring-[#141417]" />
          )}
        </div>
        <span className="text-[10px]">Pos</span>
      </Button>

      <Button
        variant="light"
        onPress={() => onViewChange('settings')}
        aria-label="Pengaturan"
        className={`flex flex-col items-center justify-center min-w-[44px] min-h-[44px] h-auto p-1 gap-1 bg-transparent rounded-xl active:scale-90 transition-all ${
          activeView === 'settings'
            ? 'text-[#10B981] font-extrabold scale-105'
            : 'text-slate-500 dark:text-zinc-400 hover:text-[#10B981]'
        }`}
      >
        <Settings className="w-5 h-5" />
        <span className="text-[10px]">Pengaturan</span>
      </Button>
    </nav>
  );
};
