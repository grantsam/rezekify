import React, { useState } from 'react';
import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react';
import { Sidebar } from './Sidebar';
import { BottomDock } from './BottomDock';
import { NotificationBell } from './NotificationBell';
import { RefreshStatus } from './RefreshStatus';
import { LogOut, User as UserIcon } from 'lucide-react';
import { Account, UpcomingBill, User } from '../types/api';
import { useVisualViewport } from '../hooks/useVisualViewport';
import { APP_MODAL_PROPS, mergeModalClassNames } from '../utils/modal';

export type DashboardView = 'overview' | 'ledger' | 'vaults' | 'chat' | 'settings';

const VIEW_LABELS: Record<DashboardView, string> = {
  overview: 'Ringkasan',
  ledger: 'Riwayat Transaksi',
  vaults: 'Tagihan & Tabungan',
  chat: 'Asisten AI',
  settings: 'Pengaturan',
};

export interface AppLayoutProps {
  children: React.ReactNode;
  activeView: DashboardView;
  onViewChange: (view: DashboardView) => void;
  accounts: Account[];
  transactionCount?: number;
  upcomingBills?: UpcomingBill[];
  user: User | null;
  onLogout: () => void;
  onOpenCreateAccount: () => void;
  onOpenSettings?: () => void;
  onOpenAdmin?: () => void;
  onQuickCapturePress?: () => void;
  isDarkMode?: boolean;
  onToggleTheme?: () => void;
  onOpenProfile?: () => void;
  isSettingsOpen?: boolean;
  lastUpdatedAt?: number | null;
  isRefreshingData?: boolean;
  onRefreshData?: () => void;
}

export const AppLayout: React.FC<AppLayoutProps> = ({
  children,
  activeView,
  onViewChange,
  accounts,
  transactionCount,
  upcomingBills = [],
  user,
  onLogout,
  onOpenCreateAccount,
  onOpenSettings,
  onOpenAdmin,
  onQuickCapturePress,
  isDarkMode,
  onToggleTheme,
  onOpenProfile,
  isSettingsOpen = false,
  lastUpdatedAt = null,
  isRefreshingData = false,
  onRefreshData,
}) => {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileLogoutConfirmOpen, setIsMobileLogoutConfirmOpen] = useState(false);
  const { isKeyboardOpen } = useVisualViewport();
  const upcomingBillsCount = upcomingBills.length;

  return (
    <div
      className={`w-full bg-slate-50 dark:bg-[#0c0c0e] text-slate-900 dark:text-slate-100 flex flex-col md:flex-row antialiased ${
        activeView === 'chat'
          ? 'h-[var(--vvh,100dvh)] max-h-[var(--vvh,100dvh)] overflow-clip'
          : 'min-h-[var(--vvh,100dvh)]'
      }`}
    >
      {/* Desktop Fixed Sidebar */}
      <Sidebar
        activeView={activeView}
        onViewChange={onViewChange}
        accounts={accounts}
        transactionCount={transactionCount}
        upcomingBillsCount={upcomingBillsCount}
        user={user}
        onLogout={onLogout}
        onOpenCreateAccount={onOpenCreateAccount}
        onOpenSettings={onOpenSettings}
        onOpenAdmin={onOpenAdmin}
        isCollapsed={isCollapsed}
        onToggleCollapse={() => setIsCollapsed(!isCollapsed)}
        isDarkMode={isDarkMode}
        onToggleTheme={onToggleTheme}
        onOpenProfile={onOpenProfile}
        isSettingsOpen={isSettingsOpen}
      />

      {/* Main Content Area */}
      <div
        className={`flex-1 flex flex-col min-w-0 min-h-0 relative z-10 transition-[padding] duration-200 ease-out ${
          activeView === 'chat'
            ? `h-full max-h-full overflow-clip ${
                isKeyboardOpen ? 'pb-0 md:pb-0' : 'pb-16 md:pb-0'
              }`
            : 'min-h-[var(--vvh,100dvh)] pb-20 md:pb-6'
        } ${isCollapsed ? 'md:pl-20' : 'md:pl-64'}`}
      >
        {/* Global Header Bar */}
        <header
          className={`sticky top-0 z-20 ${
            activeView === 'chat' && isKeyboardOpen ? 'hidden md:flex' : 'flex'
          } items-center justify-between px-4 sm:px-6 lg:px-8 py-3 bg-white/70 dark:bg-[#141417]/80 backdrop-blur-xl border-b border-slate-200/80 dark:border-zinc-800/80`}
        >
          <div className="flex items-center gap-2 md:hidden">
            <div className="relative flex items-center justify-center w-7 h-7 rounded-lg bg-emerald-500/20 border border-emerald-500/30">
              <span className="font-mono font-bold text-slate-900 dark:text-white text-xs">R</span>
              <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-emerald-400" />
            </div>
            <span className="font-semibold text-sm tracking-tight text-slate-900 dark:text-white">Rezekify</span>
          </div>

          <div className="hidden md:block">
            <span className="text-xs text-slate-600 dark:text-zinc-400 font-bold">
              {isSettingsOpen ? VIEW_LABELS.settings : VIEW_LABELS[activeView]}
            </span>
          </div>

          <div className="flex items-center gap-3 ml-auto">
            {onOpenProfile && (
              <button
                type="button"
                onClick={onOpenProfile}
                aria-label={`Akun ${user?.full_name || 'Pengguna'}`}
                title="Buka Profil Pengguna"
                className="md:hidden inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-slate-200/80 dark:border-zinc-800/80 bg-slate-100/80 dark:bg-zinc-900/60 text-slate-700 dark:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/80"
              >
                <UserIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsMobileLogoutConfirmOpen(true)}
              aria-label="Keluar"
              title="Keluar"
              className="md:hidden inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-slate-200/80 dark:border-zinc-800/80 text-slate-600 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/80 cursor-pointer"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
            </button>
            {onRefreshData && (
              <RefreshStatus
                lastUpdatedAt={lastUpdatedAt}
                isRefreshing={isRefreshingData}
                onRefresh={onRefreshData}
              />
            )}
            <NotificationBell
              upcomingBills={upcomingBills}
              onViewChange={onViewChange}
              onNavigateToVaults={() => onViewChange('vaults')}
            />
          </div>
        </header>

        {children}
      </div>

      {/* Mobile Fixed Bottom Dock */}
      {!(activeView === 'chat' && isKeyboardOpen) && (
        <BottomDock
          activeView={activeView}
          onViewChange={onViewChange}
          upcomingBillsCount={upcomingBillsCount}
          onQuickCapturePress={onQuickCapturePress}
          isSettingsOpen={isSettingsOpen}
        />
      )}

      {/* Mobile Logout Confirmation Dialog */}
      <Modal
        isOpen={isMobileLogoutConfirmOpen}
        onClose={() => setIsMobileLogoutConfirmOpen(false)}
        {...APP_MODAL_PROPS}
        classNames={mergeModalClassNames({
          base: 'bg-white dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 text-slate-900 dark:text-white rounded-[28px] shadow-2xl',
        })}
      >
        <ModalContent>
          {() => (
            <>
              <ModalHeader>
                <h3 className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-white">
                  Konfirmasi Keluar
                </h3>
              </ModalHeader>
              <ModalBody>
                <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 font-medium leading-relaxed">
                  Anda akan keluar dari akun Rezekify di perangkat ini. Anda perlu masuk kembali untuk mengakses data keuangan Anda.
                </p>
              </ModalBody>
              <ModalFooter>
                <Button
                  variant="light"
                  onPress={() => setIsMobileLogoutConfirmOpen(false)}
                  className="text-slate-600 dark:text-slate-300 font-bold rounded-xl text-xs min-h-[38px]"
                >
                  Batal
                </Button>
                <Button
                  color="danger"
                  onPress={() => {
                    setIsMobileLogoutConfirmOpen(false);
                    onLogout();
                  }}
                  className="bg-rose-600 hover:bg-rose-500 font-extrabold text-white rounded-xl text-xs shadow-md min-h-[38px]"
                >
                  Keluar dari Akun
                </Button>
              </ModalFooter>
            </>
          )}
        </ModalContent>
      </Modal>
    </div>
  );
};
