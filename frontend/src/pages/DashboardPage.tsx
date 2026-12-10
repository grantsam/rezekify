import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Button } from '@heroui/react';
import { AlertCircle, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useDashboardModals } from '../hooks/useDashboardModals';
import { useTransactionsLedger } from '../hooks/useTransactionsLedger';
import { useDashboardData } from '../hooks/useDashboardData';
import { AppLayout } from '../components/AppLayout';
import { OverviewView } from '../components/OverviewView';
import { LedgerView } from '../components/LedgerView';
import { VaultsView } from '../components/VaultsView';
import { AIChatView } from '../components/AIChatView';
import { TAUT_EASE, useHasBeenOpened, useLatchedValue } from '../utils/motion';
import { updateUserProfile } from '../services/apiClient';
import { normalizeApiError } from '../utils/errorMessages';

const ManualTransactionModal = React.lazy(() => import('../components/ManualTransactionModal').then(m => ({ default: m.ManualTransactionModal })));
const AccountModal = React.lazy(() => import('../components/AccountModal').then(m => ({ default: m.AccountModal })));
const VaultModal = React.lazy(() => import('../components/VaultModal').then(m => ({ default: m.VaultModal })));
const SimulatePurchaseModal = React.lazy(() => import('../components/SimulatePurchaseModal').then(m => ({ default: m.SimulatePurchaseModal })));
const EditTransactionModal = React.lazy(() => import('../components/EditTransactionModal').then(m => ({ default: m.EditTransactionModal })));
const EditVaultModal = React.lazy(() => import('../components/EditVaultModal').then(m => ({ default: m.EditVaultModal })));
const DepositVaultModal = React.lazy(() => import('../components/DepositVaultModal').then(m => ({ default: m.DepositVaultModal })));
const PayBillModal = React.lazy(() => import('../components/PayBillModal').then(m => ({ default: m.PayBillModal })));
const SettingsModal = React.lazy(() => import('../components/SettingsModal').then(m => ({ default: m.SettingsModal })));
const CategoryManagerModal = React.lazy(() => import('../components/CategoryManagerModal').then(m => ({ default: m.CategoryManagerModal })));
const ProfileModal = React.lazy(() => import('../components/ProfileModal').then(m => ({ default: m.ProfileModal })));
const LumpSumAllocationModal = React.lazy(() => import('../components/LumpSumAllocationModal').then(m => ({ default: m.LumpSumAllocationModal })));

type ActiveViewType = 'overview' | 'ledger' | 'vaults' | 'chat' | 'settings';

const VIEW_SWITCH_VARIANTS = {
  initial: { opacity: 0, y: 4 },
  enter: { opacity: 1, y: 0, transition: { duration: 0.16, ease: TAUT_EASE } },
  exit: { opacity: 0, y: -4, transition: { duration: 0.12, ease: TAUT_EASE } },
};

export const DashboardPage = () => {
  const { user, logout, refreshUser } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const modals = useDashboardModals();
  const ledger = useTransactionsLedger();
  const dashboard = useDashboardData();
  const hasAnimatedOverviewRef = useRef(false);

  const rawView = searchParams.get('view');
  // ponytail: url view router; upgrade to react-router nested routes if views require individual code-splitting or deep sub-paths.
  const activeView: ActiveViewType =
    rawView === 'ledger' || rawView === 'vaults' || rawView === 'chat'
      ? rawView
      : 'overview';

  const handleViewChange = (newView: ActiveViewType) => {
    if (newView === 'settings') {
      modals.openSettingsModal();
      return;
    }
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (newView === 'overview') {
        next.delete('view');
      } else {
        next.set('view', newView);
      }
      return next;
    }, { replace: true });
  };

  useEffect(() => {
    if (activeView === 'overview' && dashboard.hasLoaded && Boolean(dashboard.summary)) {
      hasAnimatedOverviewRef.current = true;
    }
  }, [activeView, dashboard.hasLoaded, dashboard.summary]);

  const [chatPrompt, setChatPrompt] = useState<string>('');
  const [settingsVersion, setSettingsVersion] = useState<number>(0);
  const [txErrorMessage, setTxErrorMessage] = useState<string | null>(null);
  const [isProfileOpen, setIsProfileOpen] = useState<boolean>(false);
  const [isLumpSumModalOpen, setIsLumpSumModalOpen] = useState<boolean>(false);

  const hasOpenedEditTx = useHasBeenOpened(modals.isEditTxModalOpen);
  const latchedTxForEdit = useLatchedValue(modals.selectedTxForEdit, modals.isEditTxModalOpen);
  const hasOpenedAccount = useHasBeenOpened(modals.isAccountModalOpen);
  const latchedAccountForEdit = useLatchedValue(modals.selectedAccountForEdit, modals.isAccountModalOpen);
  const hasOpenedVault = useHasBeenOpened(modals.isVaultModalOpen);
  const hasOpenedEditVault = useHasBeenOpened(modals.isEditVaultModalOpen);
  const latchedVaultForEdit = useLatchedValue(modals.selectedVaultForEdit, modals.isEditVaultModalOpen);
  const hasOpenedDeposit = useHasBeenOpened(modals.isDepositModalOpen);
  const latchedVaultForDeposit = useLatchedValue(modals.selectedVaultForDeposit, modals.isDepositModalOpen);
  const hasOpenedPayBill = useHasBeenOpened(modals.isPayBillModalOpen);
  const latchedVaultForPayBill = useLatchedValue(modals.selectedVaultForPayBill, modals.isPayBillModalOpen);
  const hasOpenedSimulate = useHasBeenOpened(modals.isSimulateModalOpen);
  const hasOpenedManual = useHasBeenOpened(modals.isManualModalOpen);
  const hasOpenedSettings = useHasBeenOpened(modals.isSettingsModalOpen);
  const hasOpenedCategory = useHasBeenOpened(modals.isCategoryModalOpen);
  const hasOpenedProfile = useHasBeenOpened(isProfileOpen);
  const hasOpenedLumpSum = useHasBeenOpened(isLumpSumModalOpen);

  // Inisialisasi state mode gelap berdasarkan kelas elemen root <html>
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return document.documentElement.classList.contains('dark');
    }
    return true;
  });

  const handleToggleTheme = () => {
    const root = document.documentElement;
    if (root.classList.contains('dark')) {
      root.classList.remove('dark');
      localStorage.setItem('theme', 'light');
      setIsDarkMode(false);
    } else {
      root.classList.add('dark');
      localStorage.setItem('theme', 'dark');
      setIsDarkMode(true);
    }
  };

  const activeTxError = txErrorMessage || ledger.error;

  const handleDismissTxError = () => {
    setTxErrorMessage(null);
    ledger.clearError();
  };

  const refreshAllData = async () => {
    await Promise.all([dashboard.refreshAll(), ledger.loadTransactions()]);
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login?reason=logged_out', { replace: true });
  };

  const handleToggleVaultLock = async (id: string) => {
    const updated = await dashboard.handleToggleVaultLock(id);
    if (updated) {
      showToast({
        type: 'success',
        message: updated.is_locked
          ? 'Pos dana dikunci — alokasi diamankan dari Batas Aman Harian.'
          : 'Kunci pos dana dibuka.',
      });
    }
  };

  const handleDeleteVault = async (id: string) => {
    const ok = await dashboard.handleDeleteVault(id);
    if (ok) {
      showToast({ type: 'success', message: 'Pos dana berhasil dihapus.' });
    }
  };

  const handleDeleteTransaction = async (id: string) => {
    setTxErrorMessage(null);
    ledger.clearError();
    try {
      const success = await ledger.deleteTransaction(id);
      if (success) {
        await dashboard.refreshAll();
        showToast({ type: 'success', message: 'Transaksi dihapus. Saldo rekening telah dikembalikan.' });
      } else {
        setTxErrorMessage('Transaksi gagal dihapus karena kendala sementara. Periksa jaringan Anda lalu coba lagi.');
      }
    } catch (err: unknown) {
      setTxErrorMessage(
        normalizeApiError(
          err,
          'Transaksi gagal dihapus karena gangguan koneksi atau layanan. Periksa jaringan Anda lalu coba lagi.'
        )
      );
    }
  };

  return (
    <div className="relative min-h-[var(--vvh,100dvh)] bg-slate-50 dark:bg-[#0c0c0e] text-slate-900 dark:text-slate-100 transition-colors duration-300 overflow-x-clip">
      <AppLayout
        activeView={activeView}
        onViewChange={handleViewChange}
        accounts={dashboard.accounts}
        transactionCount={ledger.pagination.total}
        upcomingBills={dashboard.summary?.upcoming_bills}
        user={user}
        onLogout={handleLogout}
        onOpenCreateAccount={modals.openCreateAccount}
        onOpenSettings={modals.openSettingsModal}
        onOpenAdmin={() => navigate('/admin')}
        onQuickCapturePress={() => {
          setChatPrompt('');
          handleViewChange('chat');
        }}
        isDarkMode={isDarkMode}
        onToggleTheme={handleToggleTheme}
        onOpenProfile={() => setIsProfileOpen(true)}
        isSettingsOpen={modals.isSettingsModalOpen}
        lastUpdatedAt={dashboard.lastUpdatedAt}
        isRefreshingData={dashboard.isLoading || ledger.isLoading}
        onRefreshData={refreshAllData}
      >
        <main
          className={
            activeView === 'chat'
              ? 'max-w-7xl mx-auto w-full flex-1 min-h-0 flex flex-col overflow-clip px-4 sm:px-6 lg:px-8 py-3 sm:py-5 gap-3'
              : 'max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-6 relative z-10'
          }
        >
          <h1 className="sr-only">Ringkasan Keuangan Rezekify</h1>

          {activeTxError && (
            <div
              role="alert"
              className="p-4 rounded-2xl border bg-rose-500/10 border-rose-500/30 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 backdrop-blur-xl flex items-start justify-between gap-3 text-sm shadow-lg"
            >
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                <div>
                  <p className="font-extrabold text-xs uppercase tracking-wider mb-0.5 text-rose-700 dark:text-rose-400">
                    {txErrorMessage ? 'Gagal Menghapus Transaksi' : 'Gagal Memuat Transaksi'}
                  </p>
                  <p className="text-slate-800 dark:text-rose-200 text-xs md:text-sm font-medium">
                    {activeTxError}
                  </p>
                </div>
              </div>
              {!txErrorMessage && (
                <Button size="sm" variant="light" onPress={() => void ledger.loadTransactions()} isDisabled={ledger.isLoading} className="min-h-[38px] text-rose-700 dark:text-rose-300">
                  Coba lagi
                </Button>
              )}
              <Button
                size="sm"
                variant="light"
                onPress={handleDismissTxError}
                aria-label="Tutup pesan kesalahan transaksi"
                className="text-slate-600 hover:text-rose-600 dark:text-rose-300 dark:hover:text-white text-xs px-2.5 py-1 min-w-[38px] min-h-[38px] rounded-xl bg-transparent"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
          )}

          {/* ACTIVE DEDICATED VIEW WITH UNIFIED FLUID TRANSITION */}
          <AnimatePresence mode="wait">
            <motion.div
              key={activeView}
              variants={VIEW_SWITCH_VARIANTS}
              initial="initial"
              animate="enter"
              exit="exit"
              className={activeView === 'chat' ? 'w-full flex-1 min-h-0 flex flex-col' : 'w-full'}
            >
              {activeView === 'overview' && (
                <OverviewView
                  summary={dashboard.summary}
                  vaults={dashboard.vaults}
                  accounts={dashboard.accounts}
                  transactions={ledger.transactions}
                  isLoading={dashboard.isLoading}
                  hasLoaded={dashboard.hasLoaded}
                  error={dashboard.error}
                  refreshTrigger={dashboard.refreshTrigger}
                  skipEntranceStagger={hasAnimatedOverviewRef.current}
                  onNavigateToLedger={() => handleViewChange('ledger')}
                  onNavigateToVaults={() => handleViewChange('vaults')}
                  onOpenCreateAccount={modals.openCreateAccount}
                  onEditAccount={modals.openEditAccount}
                  onOpenSimulateModal={modals.openSimulateModal}
                  onOpenManualModal={modals.onOpenManualModal}
                  onOpenLumpSumModal={() => setIsLumpSumModalOpen(true)}
                  onOpenChat={(prompt) => {
                    if (prompt) setChatPrompt(prompt);
                    handleViewChange('chat');
                  }}
                  onDepositVault={modals.openDepositModal}
                  onPayBillVault={modals.openPayBillModal}
                  onOpenTransaction={modals.openEditTx}
                  onRefreshData={refreshAllData}
                />
              )}

              {activeView === 'chat' && (
                <AIChatView
                  initialTelemetry={
                    dashboard.summary
                      ? {
                          operational_free_cash: dashboard.summary.operational_free_cash,
                          daily_safe_runway: dashboard.summary.daily_safe_runway,
                          days_remaining: dashboard.summary.days_remaining,
                          health_status: dashboard.summary.health_status,
                        }
                      : null
                  }
                  initialPrompt={chatPrompt}
                  settingsVersion={settingsVersion}
                  onModelChanged={refreshAllData}
                  onNavigateToLedger={() => handleViewChange('ledger')}
                  onNavigateToOverview={() => handleViewChange('overview')}
                  onDataMutated={refreshAllData}
                />
              )}

              {activeView === 'ledger' && (
                <LedgerView
                  transactions={ledger.transactions}
                  accounts={dashboard.accounts}
                  categories={dashboard.categories}
                  vaults={dashboard.vaults}
                  total={ledger.pagination.total}
                  page={ledger.pagination.page}
                  pageSize={ledger.filters.page_size ?? 20}
                  totalPages={ledger.pagination.total_pages}
                  activeFilters={ledger.filters}
                  onParamsChange={ledger.handleParamsChange}
                  onPageChange={ledger.handlePageChange}
                  onDeleteTransaction={handleDeleteTransaction}
                  onEditTransaction={modals.openEditTx}
                  onOpenManualModal={modals.openManualModal}
                  onOpenSimulateModal={modals.openSimulateModal}
                  onOpenCategoryModal={modals.openCategoryModal}
                  isLoading={ledger.isDeleting}
                />
              )}

              {activeView === 'vaults' && (
                <VaultsView
                  vaults={dashboard.vaults}
                  accounts={dashboard.accounts}
                  isLoading={dashboard.isLoading}
                  errorMessage={dashboard.vaultErrorMessage}
                  onDismissError={dashboard.clearVaultError}
                  onToggleLock={handleToggleVaultLock}
                  onEditVault={modals.openEditVault}
                  onDeleteVault={handleDeleteVault}
                  onOpenCreateVault={modals.openVaultModal}
                  onDepositVault={modals.openDepositModal}
                  onPayBillVault={modals.openPayBillModal}
                  onDataMutated={refreshAllData}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </main>

        {/* DOMAIN MODALS */}
        <React.Suspense fallback={null}>
          {hasOpenedEditTx && (
            <EditTransactionModal
              isOpen={modals.isEditTxModalOpen}
              onClose={modals.closeEditTxModal}
              onSuccess={async () => {
                modals.closeEditTxModal();
                await refreshAllData();
              }}
              transaction={latchedTxForEdit}
              accounts={dashboard.accounts}
              categories={dashboard.categories}
              vaults={dashboard.vaults}
            />
          )}

          {hasOpenedAccount && (
            <AccountModal
              isOpen={modals.isAccountModalOpen}
              onClose={modals.closeAccountModal}
              accountToEdit={latchedAccountForEdit}
              onSuccess={refreshAllData}
            />
          )}

          {hasOpenedVault && (
            <VaultModal
              isOpen={modals.isVaultModalOpen}
              onClose={modals.closeVaultModal}
              onSuccess={refreshAllData}
            />
          )}

          {hasOpenedEditVault && latchedVaultForEdit && (
            <EditVaultModal
              isOpen={modals.isEditVaultModalOpen}
              onClose={modals.closeEditVaultModal}
              onSuccess={async () => {
                modals.closeEditVaultModal();
                await refreshAllData();
              }}
              vault={latchedVaultForEdit}
            />
          )}

          {hasOpenedDeposit && (
            <DepositVaultModal
              isOpen={modals.isDepositModalOpen}
              onClose={modals.closeDepositModal}
              onSuccess={async () => {
                modals.closeDepositModal();
                await refreshAllData();
              }}
              vault={latchedVaultForDeposit ?? null}
              accounts={dashboard.accounts}
            />
          )}

          {hasOpenedPayBill && (
            <PayBillModal
              isOpen={modals.isPayBillModalOpen}
              onClose={modals.closePayBillModal}
              onSuccess={async () => {
                modals.closePayBillModal();
                await refreshAllData();
              }}
              vault={latchedVaultForPayBill ?? null}
              accounts={dashboard.accounts}
            />
          )}

          {hasOpenedSimulate && (
            <SimulatePurchaseModal
              isOpen={modals.isSimulateModalOpen}
              onClose={modals.closeSimulateModal}
            />
          )}

          {hasOpenedManual && (
            <ManualTransactionModal
              isOpen={modals.isManualModalOpen}
              onClose={modals.closeManualModal}
              accounts={dashboard.accounts}
              categories={dashboard.categories}
              vaults={dashboard.vaults}
              onSuccess={refreshAllData}
            />
          )}

          {hasOpenedSettings && (
            <SettingsModal
              isOpen={modals.isSettingsModalOpen}
              onClose={modals.closeSettingsModal}
              onSettingsUpdated={() => {
                setSettingsVersion((v) => v + 1);
                refreshAllData();
              }}
            />
          )}

          {hasOpenedCategory && (
            <CategoryManagerModal
              isOpen={modals.isCategoryModalOpen}
              onClose={modals.closeCategoryModal}
              onSuccess={refreshAllData}
              categories={dashboard.categories}
            />
          )}

          {hasOpenedProfile && (
            <ProfileModal
              isOpen={isProfileOpen}
              onClose={() => setIsProfileOpen(false)}
              user={user}
              onUpdateProfile={async (updatedData) => {
                const trimmedName = updatedData.full_name?.trim();
                if (!trimmedName) return;
                await updateUserProfile({ full_name: trimmedName });
                await refreshUser?.();
                await refreshAllData();
              }}
              onOpenSettings={() => {
                setIsProfileOpen(false);
                modals.openSettingsModal();
              }}
            />
          )}

          {hasOpenedLumpSum && (
            <LumpSumAllocationModal
              isOpen={isLumpSumModalOpen}
              onClose={() => setIsLumpSumModalOpen(false)}
              onSuccess={async () => {
                setIsLumpSumModalOpen(false);
                await refreshAllData();
              }}
              vaults={dashboard.vaults}
              accounts={dashboard.accounts}
            />
          )}
        </React.Suspense>
      </AppLayout>
    </div>
  );
};