import { render as rtlRender, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { OverviewView } from '../components/OverviewView';

const render = (ui: React.ReactElement) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>);
import { DashboardSummaryResponse, Vault, Account, Transaction } from '../types/api';
import * as apiClient from '../services/apiClient';
import * as AuthContextModule from '../context/AuthContext';

describe('OverviewView Component', () => {
  const mockSummary: DashboardSummaryResponse = {
    total_liquid_cash: 3000000,
    vault_locked_cash: 1000000,
    operational_free_cash: 2000000,
    days_remaining: 15,
    daily_safe_runway: 133333,
    today_spent: 35000,
    health_status: 'HEALTHY',
    upcoming_bills: [
      {
        name: 'Listrik PLN',
        target_amount: 300000,
        allocated_amount: 100000,
        target_date: '2026-09-30',
        days_until_due: 6,
      },
    ],
  };

  const mockVaults: Vault[] = [
    {
      id: 'v-1',
      name: 'Simpanan Pajak',
      vault_type: 'FIXED_BILL',
      target_amount: 1500000,
      allocated_amount: 1000000,
      target_date: '2026-10-15',
      is_locked: true,
    },
    {
      id: 'v-2',
      name: 'Dana Darurat',
      vault_type: 'SAVINGS',
      target_amount: 5000000,
      allocated_amount: 2500000,
      is_locked: false,
    },
  ];

  const mockAccounts: Account[] = [
    { id: 'acc-1', name: 'BCA Utama', account_type: 'BANK', current_balance: 3000000, is_active: true },
  ];

  const mockTransactions: Transaction[] = [
    {
      id: 'tx-1',
      description: 'Makan Nasi Padang',
      source_channel: 'WEB_MANUAL',
      amount: 35000,
      type: 'EXPENSE',
      category_name: 'Makanan',
      account_name: 'BCA Utama',
      transaction_date: '2026-09-28T12:00:00Z',
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      user: { id: 'overview-user', email: 'overview@example.test', full_name: 'Overview' },
      token: 'overview-token', isAuthenticated: true, isLoading: false,
      login: vi.fn(), register: vi.fn(), logout: vi.fn(),
    });
    vi.spyOn(apiClient, 'getAuthToken').mockReturnValue('overview-token');
    vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (endpoint: string) => {
      if (endpoint.includes('/analytics/spending-breakdown')) {
        return {
          period: 'daily',
          daily_safe_runway: 133333,
          total_spent_in_period: 35000,
          items: [],
        };
      }
      return null;
    });
  });

  it('shows dashboard failure instead of zero balances or onboarding', () => {
    render(
      <OverviewView
        summary={null}
        accounts={[]}
        vaults={[]}
        isLoading={false}
        hasLoaded={false}
        error="Dashboard tidak dapat dimuat"
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onRefreshData={vi.fn()}
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Dashboard tidak dapat dimuat');
    expect(screen.getByRole('button', { name: /coba lagi/i })).toBeEnabled();
    expect(screen.queryByText('Mulai Hitung Batas Aman Harian')).not.toBeInTheDocument();
    expect(screen.queryByText(/Rp\s*0\b/)).not.toBeInTheDocument();
    expect(screen.queryByText('Mode Pertahanan Kas')).not.toBeInTheDocument();
  });

  it('keeps same-session last-good data with retry error', async () => {
    const retry = vi.fn();
    const props = {
      summary: mockSummary, accounts: mockAccounts, vaults: mockVaults,
      isLoading: false, hasLoaded: true, refreshTrigger: 0,
      onNavigateToVaults: vi.fn(), onOpenCreateAccount: vi.fn(), onRefreshData: retry,
    };
    const { rerender } = render(<OverviewView {...props} />);
    rerender(<MemoryRouter><OverviewView {...props} isLoading error="Pembaruan gagal" /></MemoryRouter>);

    expect(screen.getByRole('alert')).toHaveTextContent('Pembaruan gagal');
    expect(screen.getAllByText(/Rp\s*2\.000\.000/)[0]).toBeInTheDocument();
    expect(screen.queryByTestId('overview-bento-skeleton')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /coba lagi/i })).toBeDisabled();
    rerender(<MemoryRouter><OverviewView {...props} error="Pembaruan gagal" /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /coba lagi/i }));
    expect(retry).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('expense-charts-skeleton')).not.toBeInTheDocument());
  });

  it('labels pending first load without financial guidance or onboarding', () => {
    render(<OverviewView summary={null} accounts={[]} vaults={[]} isLoading hasLoaded={false}
      refreshTrigger={0} onNavigateToVaults={vi.fn()} onOpenCreateAccount={vi.fn()} />);
    expect(screen.getByRole('status', { name: /memuat ringkasan/i })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('overview-bento-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('Mulai Hitung Batas Aman Harian')).not.toBeInTheDocument();
    expect(screen.queryByText('Mode Pertahanan Kas')).not.toBeInTheDocument();
  });

  it('renders Total Dana hero, pecahan, and Kondisi with correct telemetry and action triggers', async () => {
    const handleOpenManualModal = vi.fn();
    const handleOpenLumpSumModal = vi.fn();

    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenSimulateModal={vi.fn()}
        onOpenManualModal={handleOpenManualModal}
        onOpenLumpSumModal={handleOpenLumpSumModal}
      />
    );

    // Card 1: Batas Aman Harian
    const statusTitle = screen.getByText(/Kondisi:\s*Aman Terkendali/i);
    expect(statusTitle).toHaveClass('text-emerald-600');
    expect(screen.getByText('Batas Aman Harian')).toBeInTheDocument();
    expect(screen.getAllByText(/Rp\s*133\.333/)[0]).toBeInTheDocument();
    expect(screen.getByText('Batas belanja harian Anda agar tetap aman sampai siklus baru.')).toBeInTheDocument();
    expect(screen.getByText('Terpakai:')).toBeInTheDocument();
    expect(screen.getAllByText(/Rp\s*35\.000/)[0]).toBeInTheDocument();
    expect(screen.getByText(/Sisa Rp\s*98\.333/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Simulasi Belanja$/i })).toBeInTheDocument();

    // Pecahan: Saldo Bebas Pakai
    expect(screen.getByText('Total Dana')).toBeInTheDocument();
    expect(screen.getByText('dari 1 rekening aktif')).toBeInTheDocument();
    expect(screen.getByText('Saldo Bebas Pakai')).toBeInTheDocument();
    expect(screen.getAllByText(/Rp\s*2\.000\.000/)[0]).toBeInTheDocument();
    expect(screen.getByText(/Sisa dana yang bebas Anda gunakan tanpa mengganggu tagihan dan tabungan\./)).toBeInTheDocument();
    expect(screen.getByText(/15 hari lagi/i)).toBeInTheDocument();

    const manualBtn = screen.getByRole('button', { name: /Catat Manual/i });
    expect(manualBtn).toBeInTheDocument();
    fireEvent.click(manualBtn);
    expect(handleOpenManualModal).toHaveBeenCalledTimes(1);

    // Pecahan: Diamankan di Pos Dana
    expect(screen.getByText('Diamankan di Pos Dana')).toBeInTheDocument();
    expect(screen.getAllByText(/Rp\s*1\.000\.000/)[0]).toBeInTheDocument();
    expect(screen.getByText(/Disisihkan untuk membayar tagihan dan tabungan impian Anda\. 2 Pos Dana Aktif, 1 Tagihan H-7\./)).toBeInTheDocument();

    const lumpSumBtn = screen.getByRole('button', { name: /Alokasikan Dana ke Pos/i });
    expect(lumpSumBtn).toBeInTheDocument();
    fireEvent.click(lumpSumBtn);
    expect(handleOpenLumpSumModal).toHaveBeenCalledTimes(1);

    // Mathematical Reconciliation Strip is absent
    expect(screen.queryByText('Terkunci di Pos/Tagihan:')).not.toBeInTheDocument();
    expect(screen.queryByText('Bebas Pakai:')).not.toBeInTheDocument();
  });

  it('renders Account Capsule Strip with active accounts and triggers onOpenCreateAccount and onEditAccount', () => {
    const handleOpenCreateAccount = vi.fn();
    const handleEditAccount = vi.fn();
    const testAccounts: Account[] = [
      { id: 'acc-1', name: 'BCA Utama', account_type: 'BANK', current_balance: 3000000, is_active: true },
      { id: 'acc-2', name: 'GoPay', account_type: 'EWALLET', current_balance: 500000, is_active: true },
      { id: 'acc-3', name: 'Tunai Dompet', account_type: 'CASH', current_balance: 150000, is_active: true },
      { id: 'acc-4', name: 'Akun Nonaktif', account_type: 'BANK', current_balance: 0, is_active: false },
    ];

    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={testAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={handleOpenCreateAccount}
        onEditAccount={handleEditAccount}
      />
    );

    const strip = screen.getByTestId('account-capsule-strip');
    expect(strip).toBeInTheDocument();

    expect(within(strip).getByText('BCA Utama:')).toBeInTheDocument();
    expect(within(strip).getByText('Rp 3.000.000')).toBeInTheDocument();

    fireEvent.click(within(strip).getByRole('button', { name: /Ubah rekening BCA Utama/i }));
    expect(handleEditAccount).toHaveBeenCalledWith(testAccounts[0]);

    expect(within(strip).getByText('GoPay:')).toBeInTheDocument();
    expect(within(strip).getByText('Rp 500.000')).toBeInTheDocument();

    expect(within(strip).getByText('Tunai Dompet:')).toBeInTheDocument();
    expect(within(strip).getByText('Rp 150.000')).toBeInTheDocument();

    // Inactive account should not be rendered
    expect(within(strip).queryByText('Akun Nonaktif:')).not.toBeInTheDocument();

    // Tambah Rekening button
    const tambahRekeningBtn = within(strip).getByRole('button', { name: /Tambah Rekening/i });
    expect(tambahRekeningBtn).toBeInTheDocument();
    fireEvent.click(tambahRekeningBtn);
    expect(handleOpenCreateAccount).toHaveBeenCalledTimes(1);
  });

  it('renders liability account capsule with rose accent, CreditCard icon, Tagihan label, and Lunasi button', () => {
    const handleOpenManualModal = vi.fn();
    const liabilityAccounts: Account[] = [
      { id: 'acc-spaylater', name: 'Shopee PayLater', account_type: 'LIABILITY', current_balance: 450000, is_active: true },
    ];

    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={liabilityAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenManualModal={handleOpenManualModal}
      />
    );

    const strip = screen.getByTestId('account-capsule-strip');
    expect(strip).toBeInTheDocument();

    const capsule = within(strip).getByText('Shopee PayLater:').closest('div');
    expect(capsule).toBeInTheDocument();
    expect(capsule).toHaveClass('bg-rose-500/5');

    expect(within(strip).getByText(/Tagihan Rp\s*450\.000/)).toBeInTheDocument();

    const lunasiBtn = within(strip).getByRole('button', { name: /Lunasi tagihan Shopee PayLater/i });
    expect(lunasiBtn).toBeInTheDocument();
    fireEvent.click(lunasiBtn);
    expect(handleOpenManualModal).toHaveBeenCalledTimes(1);
  });

  it('hides Lunasi button when liability account balance is 0', () => {
    const liabilityAccounts: Account[] = [
      { id: 'acc-spaylater', name: 'Shopee PayLater', account_type: 'LIABILITY', current_balance: 0, is_active: true },
    ];

    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={liabilityAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
      />
    );

    const strip = screen.getByTestId('account-capsule-strip');
    expect(within(strip).getByText('Shopee PayLater:')).toBeInTheDocument();
    expect(within(strip).getByText(/Tagihan Rp\s*0/)).toBeInTheDocument();
    expect(within(strip).queryByRole('button', { name: /Lunasi tagihan Shopee PayLater/i })).not.toBeInTheDocument();
  });

  it('renders Utang/PayLater pecahan when total_liability_debt > 0', () => {
    const summaryWithDebt: DashboardSummaryResponse = {
      ...mockSummary,
      total_liability_debt: 750000,
    };

    render(
      <OverviewView
        summary={summaryWithDebt}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
      />
    );

    const badge = screen.getByTestId('liability-debt-badge');
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent(/Utang\/PayLater/);
    expect(badge).toHaveTextContent(/Rp\s*750\.000/);
  });

  it('renders negative remaining budget correctly when today_spent exceeds daily runway in Kondisi card', () => {
    const overspentSummary: DashboardSummaryResponse = {
      ...mockSummary,
      daily_safe_runway: 100000,
      today_spent: 150000,
      health_status: 'WARNING',
    };

    render(
      <OverviewView
        summary={overspentSummary}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenSimulateModal={vi.fn()}
      />
    );

    const statusTitle = screen.getByText(/Kondisi:\s*Waspada/i);
    expect(statusTitle).toHaveClass('text-amber-600');
    expect(screen.getByText(/\+Rp\s*50\.000/)).toBeInTheDocument();
    expect(screen.queryByText('Terkunci di Pos/Tagihan:')).not.toBeInTheDocument();
    expect(screen.queryByText('Bebas Pakai:')).not.toBeInTheDocument();
  });

  it('renders Tier 2 side-by-side: ExpenseCharts and RecentTransactionsCard and handles navigation to ledger', () => {
    const handleNavigateToLedger = vi.fn();
    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToLedger={handleNavigateToLedger}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenSimulateModal={vi.fn()}
      />
    );

    // RecentTransactionsCard rendered with transaction item
    expect(screen.getByText('Transaksi Terakhir')).toBeInTheDocument();
    expect(screen.getByText('Makan Nasi Padang')).toBeInTheDocument();

    // Clicking "Lihat Semua di Buku Besar" invokes onNavigateToLedger
    const recentTransactionsCard = screen.getByText('Transaksi Terakhir').closest('.w-full.h-full');
    const viewAllBtn = within(recentTransactionsCard as HTMLElement).getByRole('button', { name: /Lihat Semua/i });
    fireEvent.click(viewAllBtn);
    expect(handleNavigateToLedger).toHaveBeenCalledTimes(1);
  });

  it('renders Tier 3 side-by-side: UpcomingBillsCard and Priority Vaults card', () => {
    const handleNavigateToVaults = vi.fn();
    const handleOpenSimulate = vi.fn();

    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={handleNavigateToVaults}
        onOpenCreateAccount={vi.fn()}
        onOpenSimulateModal={handleOpenSimulate}
      />
    );

    // Upcoming bills
    expect(screen.getByText('Listrik PLN')).toBeInTheDocument();

    // Priority Vaults
    expect(screen.getByText('Pos Dana Prioritas')).toBeInTheDocument();
    expect(screen.getByText('Simpanan Pajak')).toBeInTheDocument();
    expect(screen.getByText('Dana Darurat')).toBeInTheDocument();
    expect(screen.getAllByText('Rp 1.000.000')[0]).toBeInTheDocument();
    expect(screen.getByText('/ Rp 1.500.000')).toBeInTheDocument();

    const vaultProgress = screen.getByRole('progressbar', { name: /Progres Simpanan Pajak/i });
    expect(vaultProgress).toBeInTheDocument();
    expect(vaultProgress).toHaveAttribute('aria-valuenow', '67');

    // Redundant simulate button in vaults card is removed
    const vaultsCard = screen.getByText('Pos Dana Prioritas').closest('.p-6') as HTMLElement;
    expect(within(vaultsCard).queryByRole('button', { name: /^Simulasi Belanja$/i })).not.toBeInTheDocument();

    // View all vaults button
    const viewAllVaultsBtn = screen.getByRole('button', { name: /Lihat Semua Pos Dana/i });
    fireEvent.click(viewAllVaultsBtn);
    expect(handleNavigateToVaults).toHaveBeenCalledTimes(1);
  });

  it('does NOT render RunwayMetricCard in OverviewView', () => {
    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenSimulateModal={vi.fn()}
      />
    );

    // RunwayMetricCard has text "Batas Belanja Harian (Runway)" and "DAILY SAFE RUNWAY"
    expect(screen.queryByText('Batas Belanja Harian (Runway)')).not.toBeInTheDocument();
    expect(screen.queryByText('DAILY SAFE RUNWAY')).not.toBeInTheDocument();
  });

  it('renders friendly onboarding card when accounts is empty', () => {
    const handleOpenCreateAccount = vi.fn();
    render(
      <OverviewView
        summary={mockSummary}
        vaults={[]}
        accounts={[]}
        transactions={[]}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={handleOpenCreateAccount}
        onOpenSimulateModal={vi.fn()}
      />
    );

    expect(screen.getByText('Mulai Hitung Batas Aman Harian')).toBeInTheDocument();
    const ctaBtn = screen.getByRole('button', { name: /Tambah Rekening Pertama/i });
    fireEvent.click(ctaBtn);
    expect(handleOpenCreateAccount).toHaveBeenCalledTimes(1);
  });

  it('does NOT render AISpotlightHero in OverviewView', () => {
    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenSimulateModal={vi.fn()}
      />
    );

    expect(screen.queryByText('Asisten AI Rezekify')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Buka Asisten AI/i })).not.toBeInTheDocument();
  });

  it('renders serene empty state and H-7 Bersih badge when upcoming_bills is empty', () => {
    const emptyBillsSummary: DashboardSummaryResponse = {
      ...mockSummary,
      upcoming_bills: [],
    };
    render(
      <OverviewView
        summary={emptyBillsSummary}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenSimulateModal={vi.fn()}
      />
    );
    expect(screen.getByText('Semua Komitmen Aman')).toBeInTheDocument();
    expect(screen.getAllByText('H-7 Bersih').length).toBeGreaterThanOrEqual(1);
  });

  it('triggers onDepositVault and onPayBillVault when action buttons are clicked in priority vaults list', () => {
    const handleDeposit = vi.fn();
    const handlePayBill = vi.fn();

    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenSimulateModal={vi.fn()}
        onDepositVault={handleDeposit}
        onPayBillVault={handlePayBill}
      />
    );

    const payBillBtn = screen.getByRole('button', { name: /Bayar Tagihan/i });
    expect(payBillBtn).toBeInTheDocument();
    fireEvent.click(payBillBtn);
    expect(handlePayBill).toHaveBeenCalledWith(mockVaults[0]);

    const depositBtn = screen.getByRole('button', { name: /Tambah Dana/i });
    expect(depositBtn).toBeInTheDocument();
    fireEvent.click(depositBtn);
    expect(handleDeposit).toHaveBeenCalledWith(mockVaults[1]);
  });

  it('renders QuickCaptureBar and handles transaction submission triggering onRefreshData', async () => {
    const handleRefreshData = vi.fn();
    const submitChatSpy = vi.spyOn(apiClient, 'submitChatMessage').mockResolvedValue({
      reply: 'Tercatat: Makan siang Rp 25.000 (GoPay)',
      message_id: 'msg-1',
      transaction: null,
    });

    render(
      <OverviewView
        summary={mockSummary}
        vaults={mockVaults}
        accounts={mockAccounts}
        transactions={mockTransactions}
        isLoading={false}
        refreshTrigger={0}
        onNavigateToVaults={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenSimulateModal={vi.fn()}
        onRefreshData={handleRefreshData}
      />
    );

    const input = screen.getByPlaceholderText('Ketik mutasi, tempel foto struk kasir, atau rekam suara...');
    expect(input).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'Makan siang 25rb Gopay' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    expect(submitChatSpy).toHaveBeenCalledWith('Makan siang 25rb Gopay');
    await waitFor(() => {
      expect(handleRefreshData).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText('Tercatat: Makan siang Rp 25.000 (GoPay)')).toBeInTheDocument();
  });

  describe('in-cockpit pre-purchase simulation drawer', () => {
    it('expands and collapses in-cockpit pre-purchase simulation drawer on trigger button click', () => {
      render(
        <OverviewView
          summary={mockSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      const toggleBtn = screen.getByRole('button', { name: /^Simulasi Belanja$/i });
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('runway-simulation-panel')).not.toBeInTheDocument();

      fireEvent.click(toggleBtn);
      expect(screen.getByRole('button', { name: /Tutup Simulasi/i })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByTestId('runway-simulation-panel')).toBeInTheDocument();

      // Collapse again
      fireEvent.click(screen.getByRole('button', { name: /Tutup Simulasi/i }));
      expect(screen.queryByTestId('runway-simulation-panel')).not.toBeInTheDocument();
    });

    it('calculates projected runway and delta deterministically on client without API calls', () => {
      render(
        <OverviewView
          summary={mockSummary} // operational_free_cash: 2,000,000, days_remaining: 15, daily_safe_runway: 133,333
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /^Simulasi Belanja$/i }));
      const input = screen.getByPlaceholderText(/Contoh: 150\.000/i);

      // Type planned amount: 500,000 -> projected free cash = 1,500,000 -> projected daily = 100,000 -> delta = 33,333
      fireEvent.change(input, { target: { value: '500000' } });

      expect(screen.getByTestId('projected-daily-runway')).toHaveTextContent('Rp 100.000');
      expect(screen.getByTestId('simulation-daily-drop')).toHaveTextContent('-Rp 33.333');
      expect(screen.getByTestId('projected-free-cash')).toHaveTextContent('Rp 1.500.000');
      expect(screen.getByText(/Belanja aman/i)).toBeInTheDocument();
    });

    it('increments planned nominal cumulatively when quick chips are clicked and resets nominal on reset button click', () => {
      render(
        <OverviewView
          summary={mockSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /^Simulasi Belanja$/i }));
      const input = screen.getByPlaceholderText(/Contoh: 150\.000/i) as HTMLInputElement;

      // Quick chips have descriptive aria-labels
      const chip50k = screen.getByRole('button', { name: /Tambah 50 ribu rupiah/i });
      expect(chip50k).toBeInTheDocument();
      fireEvent.click(chip50k);
      expect(input.value).toBe('50.000');

      const chip100k = screen.getByRole('button', { name: /Tambah 100 ribu rupiah/i });
      expect(chip100k).toBeInTheDocument();
      fireEvent.click(chip100k);
      expect(input.value).toBe('150.000');

      // Reset button clears nominal
      fireEvent.click(screen.getByRole('button', { name: /Reset/i }));
      expect(input.value).toBe('');
    });

    it('aligns status with dynamic safe_runway_threshold (50k vs default 30k) (Review Focus 4)', () => {
      const customSummary = {
        ...mockSummary,
        operational_free_cash: 600000,
        days_remaining: 15,
        daily_safe_runway: 40000,
        safe_runway_threshold: 50000,
      };

      render(
        <OverviewView
          summary={customSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /^Simulasi Belanja$/i }));
      const input = screen.getByPlaceholderText(/Contoh: 150\.000/i);

      // Projected runway: (600,000 - 150,000) / 15 = 30,000.
      // With safe_runway_threshold = 50,000, 30,000 is WARNING (Waspada)
      fireEvent.change(input, { target: { value: '150000' } });
      expect(screen.getByTestId('simulation-status-badge')).toHaveTextContent(/Waspada/i);
    });

    it('handles deficit when planned amount exceeds operational free cash and guards against zero days remaining (Review Focus 1, 2)', () => {
      const zeroDaysSummary = {
        ...mockSummary,
        operational_free_cash: 100000,
        days_remaining: 0,
        daily_safe_runway: 100000,
      };

      render(
        <OverviewView
          summary={zeroDaysSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /^Simulasi Belanja$/i }));
      const input = screen.getByPlaceholderText(/Contoh: 150\.000/i);

      // Amount exceeds free cash (200,000 > 100,000)
      fireEvent.change(input, { target: { value: '200000' } });

      expect(screen.getByTestId('simulation-status-badge')).toHaveTextContent(/Defisit/i);
      expect(screen.getByText(/Nominal melebihi Saldo Bebas Pakai saat ini/i)).toBeInTheDocument();
      expect(screen.getByTestId('projected-free-cash')).toHaveTextContent('Rp 0');
    });

    it('sanitizes invalid or negative input strings without NaN (Review Focus 3)', () => {
      render(
        <OverviewView
          summary={mockSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /^Simulasi Belanja$/i }));
      const input = screen.getByPlaceholderText(/Contoh: 150\.000/i);

      fireEvent.change(input, { target: { value: 'abc-50.000xyz' } });
      expect(screen.getByTestId('projected-daily-runway')).not.toHaveTextContent('NaN');
    });

    it('bridges planned amount into QuickCaptureBar via draftText and closes simulation drawer (Review Focus 5)', () => {
      render(
        <OverviewView
          summary={mockSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /^Simulasi Belanja$/i }));

      // Projected calculation card has aria-live="polite"
      const projectedCard = screen.getByTestId('projected-card');
      expect(projectedCard).toBeInTheDocument();
      expect(projectedCard).toHaveAttribute('aria-live', 'polite');

      // Bridge button is disabled when nominal <= 0
      const bridgeBtn = screen.getByRole('button', { name: /Lanjut Catat Pengeluaran/i });
      expect(bridgeBtn).toBeDisabled();

      const input = screen.getByPlaceholderText(/Contoh: 150\.000/i);
      fireEvent.change(input, { target: { value: '150000' } });

      expect(bridgeBtn).not.toBeDisabled();
      fireEvent.click(bridgeBtn);

      // Drawer closed
      expect(screen.queryByTestId('runway-simulation-panel')).not.toBeInTheDocument();

      // QuickCaptureBar command input populated
      const commandInput = screen.getByPlaceholderText(/Ketik mutasi/i) as HTMLInputElement;
      expect(commandInput.value).toBe('Beli Rp 150.000');
    });
  });

  describe('contextual survival guidance', () => {
    it('renders contextual survival guidance banner with headline and tactical action', () => {
      const criticalSummary: DashboardSummaryResponse = {
        ...mockSummary,
        operational_free_cash: 150000,
        daily_safe_runway: 15000,
        days_remaining: 10,
        survival_guidance: {
          tone: 'CRITICAL',
          headline: 'Mode Hemat Terarah',
          message: 'Jatah harian Rp 15.000/hari berada di bawah standar makan harian. Utamakan makan 1-2x warteg atau memasak sendiri.',
          tactical_action: 'Tunda pos hiburan/jajan di luar hingga siklus baru 10 hari lagi.',
        },
      };

      render(
        <OverviewView
          summary={criticalSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      expect(screen.getByText('Mode Hemat Terarah')).toBeInTheDocument();
      expect(screen.getByText(/standar makan harian/i)).toBeInTheDocument();
      expect(screen.getByText(/Tunda pos hiburan/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Buka Simulasi Belanja/i })).toBeInTheDocument();
    });

    it('invokes simulation drawer toggle when clicking Buka Simulasi Belanja in guidance banner', () => {
      const warningSummary: DashboardSummaryResponse = {
        ...mockSummary,
        daily_safe_runway: 25000,
        survival_guidance: {
          tone: 'WARNING',
          headline: 'Mode Waspada Santai',
          message: 'Jatah harian Rp 25.000/hari cukup untuk kebutuhan harian, namun mendekati batas aman.',
          tactical_action: 'Pertahankan ritme harian agar cadangan tetap terjaga menuju akhir siklus.',
        },
      };

      render(
        <OverviewView
          summary={warningSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      const simBtn = screen.getByRole('button', { name: /Buka Simulasi Belanja/i });
      fireEvent.click(simBtn);

      // Verifies the in-cockpit simulation panel expands
      expect(screen.getByTestId('runway-simulation-panel')).toBeInTheDocument();
    });

    it('navigates to vaults when clicking Lihat Pos in Tier 1 Mode Pertahanan Kas', () => {
      const handleNavigateToVaults = vi.fn();
      const emptyCashSummary: DashboardSummaryResponse = {
        ...mockSummary,
        operational_free_cash: 0,
        daily_safe_runway: 0,
        survival_guidance: {
          tone: 'CRITICAL',
          headline: 'Mode Pertahanan Kas',
          message: 'Kas operasional bebas telah habis untuk siklus ini.',
          tactical_action: 'Tinjau pos tabungan atau kurangi belanja non-esensial selama 15 hari ke depan.',
        },
      };

      render(
        <OverviewView
          summary={emptyCashSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={handleNavigateToVaults}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      const vaultsCta = screen.getByRole('button', { name: /Lihat Pos Simpanan/i });
      fireEvent.click(vaultsCta);
      expect(handleNavigateToVaults).toHaveBeenCalledTimes(1);
    });

    it('falls back to deterministic client calculation if summary has no survival_guidance (Review Focus 5)', () => {
      const summaryWithoutGuidance: DashboardSummaryResponse = {
        ...mockSummary,
        operational_free_cash: 180000,
        daily_safe_runway: 18000,
        days_remaining: 10,
        survival_guidance: undefined,
      };

      render(
        <OverviewView
          summary={summaryWithoutGuidance}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
        />
      );

      // Client fallback generated Mode Hemat Terarah
      expect(screen.getByText('Mode Hemat Terarah')).toBeInTheDocument();
      expect(screen.getByText(/Rp 18\.000\/hari/)).toBeInTheDocument();
    });

    it('passes onOpenChat to QuickCaptureBar and triggers onOpenChat when sparkles button or assistant chip is clicked', () => {
      const handleOpenChat = vi.fn();
      render(
        <OverviewView
          summary={mockSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
          onOpenSimulateModal={vi.fn()}
          onOpenChat={handleOpenChat}
        />
      );

      const assistantChip = screen.getByRole('button', { name: /Buka percakapan dengan Asisten AI/i });
      fireEvent.click(assistantChip);
      expect(handleOpenChat).toHaveBeenCalledTimes(1);

      const sparklesBtn = screen.getByRole('button', { name: /Buka Percakapan Asisten AI/i });
      fireEvent.click(sparklesBtn);
      expect(handleOpenChat).toHaveBeenCalledTimes(2);
    });
  });

  describe('initial-only entrance stagger and crisp motion', () => {
    it('renders visible overview content immediately without hidden initial stagger opacity when skipEntranceStagger is true', async () => {
      const { container } = render(
        <OverviewView
          summary={mockSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          transactions={mockTransactions}
          isLoading={false}
          refreshTrigger={0}
          skipEntranceStagger={true}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
        />
      );

      const root = container.firstElementChild as HTMLElement;
      expect(root).not.toHaveStyle({ opacity: '0' });
      expect(container.querySelector('[style*="blur("]')).toBeNull();
      expect(screen.getByText('Batas Aman Harian')).toBeVisible();
      await waitFor(() => expect(screen.queryByTestId('expense-charts-skeleton')).not.toBeInTheDocument());
    });

    it('uses crisp opacity/translate entrance without filter blur on initial stagger', async () => {
      const { container } = render(
        <OverviewView
          summary={mockSummary}
          vaults={mockVaults}
          accounts={mockAccounts}
          transactions={mockTransactions}
          isLoading={false}
          refreshTrigger={0}
          skipEntranceStagger={false}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={vi.fn()}
        />
      );

      expect(container.querySelector('[style*="blur("]')).toBeNull();
      await waitFor(() => expect(screen.queryByTestId('expense-charts-skeleton')).not.toBeInTheDocument());
    });
  });

  describe('hierarki Ringkasan D3', () => {
    const d3Accounts: Account[] = [
      { id: 'acc-1', name: 'BCA Utama', account_type: 'BANK', current_balance: 2000000, is_active: true },
      { id: 'acc-2', name: 'GoPay', account_type: 'EWALLET', current_balance: 1000000, is_active: true },
      { id: 'acc-3', name: 'Rekening Lama', account_type: 'BANK', current_balance: 3100000, is_active: false },
      { id: 'acc-4', name: 'Shopee PayLater', account_type: 'LIABILITY', current_balance: 450000, is_active: true },
    ];
    const d3Summary: DashboardSummaryResponse = {
      ...mockSummary,
      // Sengaja berbeda dari jumlah rekening: hero satu sumber dari backend.
      total_liquid_cash: 9999999,
      operational_free_cash: 1550000,
      vault_locked_cash: 1000000,
      total_liability_debt: 450000,
    };
    const renderD3 = (summary: DashboardSummaryResponse = d3Summary, onOpenCreateAccount = vi.fn()) =>
      render(
        <OverviewView
          summary={summary}
          vaults={mockVaults}
          accounts={d3Accounts}
          transactions={mockTransactions}
          isLoading={false}
          refreshTrigger={0}
          onNavigateToVaults={vi.fn()}
          onOpenCreateAccount={onOpenCreateAccount}
        />
      );
    const isBefore = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

    it('membuka Ringkasan dengan Total Dana satu sumber dari summary backend', () => {
      renderD3();
      const hero = screen.getByTestId('total-dana-hero');
      expect(within(hero).getByText('Total Dana')).toBeInTheDocument();
      expect(within(hero).getByText('Rp 9.999.999')).toBeInTheDocument();
      expect(within(hero).getByText('dari 2 rekening aktif')).toBeInTheDocument();
      expect(within(hero).queryByText(/Rp\s*6\.100\.000|Rp\s*3\.450\.000/)).not.toBeInTheDocument();
    });

    it('fallback Total Dana hitung frontend bila summary.total_liquid_cash tidak ada', () => {
      renderD3({ ...d3Summary, total_liquid_cash: undefined as any });
      const hero = screen.getByTestId('total-dana-hero');
      expect(within(hero).getByText('Rp 3.000.000')).toBeInTheDocument();
      expect(within(hero).getByText('dari 2 rekening aktif')).toBeInTheDocument();
    });

    it('pecahan melebihi Total Dana (bebas ter-clamp 0) diberi copy penjelas, bukan klaim proporsi', () => {
      renderD3({
        ...d3Summary,
        total_liquid_cash: 1000000,
        operational_free_cash: 0,
        vault_locked_cash: 1000000,
        total_liability_debt: 450000,
      });
      const breakdown = screen.getByTestId('dana-breakdown');
      expect(within(breakdown).getByText(/melebihi Total Dana/i)).toBeInTheDocument();
      const bar = within(breakdown).getByRole('img');
      expect(bar.getAttribute('aria-label')).not.toMatch(/^Proporsi Total Dana/);
      expect(bar.getAttribute('aria-label')).toMatch(/melebihi Total Dana/i);
    });

    it('menampilkan pecahan Saldo Bebas, Pos Dana, Utang/PayLater dan bar proporsi ber-aria-label', () => {
      renderD3();
      const breakdown = screen.getByTestId('dana-breakdown');
      expect(within(screen.getByTestId('saldo-bebas-tile')).getByText('Saldo Bebas Pakai')).toBeInTheDocument();
      expect(within(screen.getByTestId('saldo-bebas-tile')).getByText('Rp 1.550.000')).toBeInTheDocument();
      expect(within(screen.getByTestId('pos-dana-tile')).getByText('Diamankan di Pos Dana')).toBeInTheDocument();
      expect(within(screen.getByTestId('pos-dana-tile')).getByText('Rp 1.000.000')).toBeInTheDocument();
      expect(within(screen.getByTestId('utang-tile')).getByText('Utang/PayLater')).toBeInTheDocument();
      expect(within(screen.getByTestId('utang-tile')).getByText('Rp 450.000')).toBeInTheDocument();
      const bar = within(breakdown).getByRole('img', { name: /Proporsi Total Dana/i });
      expect(bar.getAttribute('aria-label')).toMatch(
        /Saldo Bebas Pakai Rp\s*1\.550\.000.*Diamankan di Pos Dana Rp\s*1\.000\.000.*Utang\/PayLater Rp\s*450\.000/
      );
    });

    it('menyembunyikan Utang/PayLater bila nol', () => {
      renderD3({ ...d3Summary, total_liability_debt: 0, operational_free_cash: 2000000 });
      const breakdown = screen.getByTestId('dana-breakdown');
      expect(screen.queryByTestId('utang-tile')).not.toBeInTheDocument();
      expect(screen.queryByText('Utang/PayLater')).not.toBeInTheDocument();
      expect(within(breakdown).getByRole('img', { name: /Proporsi Total Dana/i }).getAttribute('aria-label'))
        .not.toMatch(/Utang/);
    });

    it('hero Total Dana diperkaya rincian per rekening aktif dan statistik siklus', () => {
      renderD3();
      const hero = screen.getByTestId('total-dana-hero');
      const rincian = within(hero).getByTestId('hero-account-breakdown');
      expect(within(rincian).getByText(/BCA Utama/)).toBeInTheDocument();
      expect(within(rincian).getByText('Rp 2.000.000')).toBeInTheDocument();
      expect(within(rincian).getByText(/GoPay/)).toBeInTheDocument();
      expect(within(rincian).getByText('Rp 1.000.000')).toBeInTheDocument();
      // Rekening nonaktif tidak masuk rincian hero.
      expect(within(rincian).queryByText(/Rekening Lama/)).not.toBeInTheDocument();
      expect(within(hero).getByText(/1 rekening nonaktif/)).toBeInTheDocument();
      expect(within(hero).getByText(/15 hari tersisa/)).toBeInTheDocument();
      expect(within(hero).getByText(/Jatah Aman/)).toBeInTheDocument();
    });

    it('mengurutkan DOM: QuickCapture, Pemasukan/Pengeluaran/Selisih, Total Dana, Saldo Bebas, Kondisi, Pos Dana, Rekening, Analitik, Transaksi, Pengingat, Pos Prioritas', () => {
      const onOpenCreateAccount = vi.fn();
      renderD3(d3Summary, onOpenCreateAccount);
      const quick = screen.getByPlaceholderText('Ketik mutasi, tempel foto struk kasir, atau rekam suara...');
      const cycleBand = screen.getByTestId('cycle-summary-band-skeleton');
      expect(screen.getAllByTestId('cycle-summary-band-skeleton')).toHaveLength(1);
      const total = screen.getByText('Total Dana');
      const saldo = screen.getByText('Saldo Bebas Pakai');
      const kondisi = screen.getByText(/Kondisi:\s*Aman Terkendali/i);
      const posTile = screen.getByTestId('pos-dana-tile');
      const rekening = screen.getByText('Rekening & Dompet');
      const analitik = screen.getByTestId('analitik-tile');
      const transaksi = screen.getByText('Transaksi Terakhir');
      const pengingat = screen.getByText(/Pengingat Tagihan/i);
      const posDana = screen.getByText('Pos Dana Prioritas');
      expect(isBefore(quick, cycleBand)).toBe(true);
      expect(isBefore(cycleBand, total)).toBe(true);
      expect(isBefore(total, saldo)).toBe(true);
      expect(isBefore(saldo, kondisi)).toBe(true);
      expect(isBefore(kondisi, posTile)).toBe(true);
      expect(isBefore(posTile, rekening)).toBe(true);
      expect(isBefore(rekening, analitik)).toBe(true);
      expect(isBefore(analitik, transaksi)).toBe(true);
      expect(isBefore(transaksi, pengingat)).toBe(true);
      expect(isBefore(pengingat, posDana)).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: /^Kelola$/i }));
      expect(onOpenCreateAccount).toHaveBeenCalledTimes(1);
    });

    it('bento asimetris 12 kolom: span hero 8x2, Saldo/Kondisi 4, Pos 5, Utang 3, Rekening 4, Pengingat 7, Transaksi 5, Pos Prioritas 5, Analitik 7', () => {
      renderD3();
      expect(screen.getByTestId('total-dana-tile').className).toContain('lg:col-span-8');
      expect(screen.getByTestId('total-dana-tile').className).toContain('lg:row-span-2');
      expect(screen.getByTestId('saldo-bebas-tile').className).toContain('lg:col-span-4');
      expect(screen.getByTestId('kondisi-tile').className).toContain('lg:col-span-4');
      expect(screen.getByTestId('pos-dana-tile').className).toContain('lg:col-span-5');
      expect(screen.getByTestId('utang-tile').className).toContain('lg:col-span-3');
      expect(screen.getByTestId('rekening-tile').className).toContain('lg:col-span-4');
      expect(screen.getByTestId('pengingat-tile').className).toContain('lg:col-span-7');
      expect(screen.getByTestId('transaksi-tile').className).toContain('lg:col-span-5');
      expect(screen.getByTestId('pos-prioritas-tile').className).toContain('lg:col-span-5');
      expect(screen.getByTestId('analitik-tile').className).toContain('lg:col-span-7');
    });

    it('tanpa utang tile Pos Dana melebar span 8, bukan lubang', () => {
      renderD3({ ...d3Summary, total_liability_debt: 0, operational_free_cash: 2000000 });
      expect(screen.queryByTestId('utang-tile')).not.toBeInTheDocument();
      expect(screen.getByTestId('pos-dana-tile').className).toContain('lg:col-span-8');
    });
  });

  it('Pos Dana Prioritas: tagihan lunas periode berjalan tampil chip Lunas meski 0%', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 11, 10, 0, 0));
    try {
      const paidVaults: Vault[] = [
        {
          id: 'v-paid', name: 'Listrik PLN', vault_type: 'FIXED_BILL',
          target_amount: 150000, allocated_amount: 0, target_date: '2027-01-11',
          is_locked: false, last_paid_at: '2026-12-10T10:00:00', last_paid_amount: 150000,
        },
        {
          id: 'v-unpaid', name: 'Internet', vault_type: 'FIXED_BILL',
          target_amount: 200000, allocated_amount: 0, target_date: '2026-12-16',
          is_locked: false, last_paid_at: null,
        },
      ];
      render(
        <OverviewView
          summary={mockSummary} vaults={paidVaults} accounts={mockAccounts}
          transactions={mockTransactions} isLoading={false} refreshTrigger={0}
          onNavigateToVaults={vi.fn()} onOpenCreateAccount={vi.fn()}
          onPayBillVault={vi.fn()} onDepositVault={vi.fn()}
        />
      );
      const paidRow = screen.getByText('Listrik PLN').closest('.bg-slate-50\\/90') as HTMLElement;
      expect(within(paidRow).getByText('Lunas')).toBeInTheDocument();
      expect(within(paidRow).getByText('0%')).toBeInTheDocument();
      const unpaidRow = screen.getByText('Internet').closest('.bg-slate-50\\/90') as HTMLElement;
      expect(within(unpaidRow).queryByText('Lunas')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('L3: Pos Dana Prioritas list starts at top (no my-auto / justify-between centering)', () => {
    render(
      <OverviewView
        summary={mockSummary} vaults={mockVaults} accounts={mockAccounts}
        transactions={mockTransactions} isLoading={false} refreshTrigger={0}
        onNavigateToVaults={vi.fn()} onOpenCreateAccount={vi.fn()} onOpenSimulateModal={vi.fn()}
      />
    );
    const list = screen.getByText('Simpanan Pajak').closest('.space-y-3') as HTMLElement;
    expect(list).not.toBeNull();
    expect(list.className).not.toContain('my-auto');
    const cardBody = screen.getByText('Pos Dana Prioritas').closest('.p-6') as HTMLElement;
    expect(cardBody.className).not.toContain('justify-between');
  });

});
