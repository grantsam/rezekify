import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { UpcomingBillsCard } from '../components/UpcomingBillsCard';
import { Vault } from '../types/api';

describe('UpcomingBillsCard Component', () => {
  it('renders upcoming bill warning when bills due within 7 days exist with calm badge for >3 days', () => {
    const mockBills = [
      {
        name: 'Sewa Kos',
        target_amount: 1500000,
        allocated_amount: 500000,
        target_date: '2026-09-23',
        days_until_due: 5,
      },
    ];
    render(<UpcomingBillsCard bills={mockBills} />);
    expect(screen.getByText(/Sewa Kos/i)).toBeInTheDocument();
    expect(screen.getByText(/5 hari lagi/i)).toBeInTheDocument();
    expect(screen.getByText(/Kurang Rp 1.000.000/i)).toBeInTheDocument();
    expect(screen.getByText('H-5')).toBeInTheDocument();
  });

  it('renders high-priority urgency badge with pulsing dot when days_until_due <= 3', () => {
    const mockBills = [
      {
        name: 'Listrik & Air',
        target_amount: 500000,
        allocated_amount: 200000,
        target_date: '2026-09-21',
        days_until_due: 2,
      },
    ];
    render(<UpcomingBillsCard bills={mockBills} />);
    expect(screen.getByText(/Listrik & Air/i)).toBeInTheDocument();
    expect(screen.getByText(/2 hari lagi/i)).toBeInTheDocument();
    const badge = screen.getByText('H-2');
    expect(badge).toBeInTheDocument();
    expect(badge.className).toContain('text-rose-300');
    expect(badge.className).toContain('bg-rose-500/20');
  });

  it('matches vault actions via vault_id even when names differ', () => {
    const handlePay = vi.fn();
    const mockBills = [
      {
        name: 'Listrik PLN Oktober',
        target_amount: 300000,
        allocated_amount: 100000,
        target_date: '2026-09-30',
        days_until_due: 4,
        vault_id: 'v-1',
      },
    ];
    const mockVaults: Vault[] = [
      {
        id: 'v-1',
        name: 'Tagihan Listrik',
        vault_type: 'FIXED_BILL',
        target_amount: 300000,
        allocated_amount: 100000,
        is_locked: false,
      },
    ];
    render(<UpcomingBillsCard bills={mockBills} vaults={mockVaults} onPayBillVault={handlePay} />);

    const bayarBtn = screen.getByRole('button', { name: /bayar tagihan listrik pln oktober/i });
    fireEvent.click(bayarBtn);
    expect(handlePay).toHaveBeenCalledWith(mockVaults[0]);
  });

  it('renders skeleton loader when isLoading is true', () => {
    render(<UpcomingBillsCard isLoading={true} />);
    const skeleton = screen.getByTestId('upcoming-bills-skeleton');
    expect(skeleton).toBeInTheDocument();
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
  });

  it('renders reassurance card when bills list is empty', () => {
    render(<UpcomingBillsCard bills={[]} />);
    expect(screen.getByTestId('upcoming-bills-empty')).toBeInTheDocument();
    expect(screen.getByText('Semua Komitmen Aman')).toBeInTheDocument();
    expect(
      screen.getByText('Tidak ada tagihan atau komitmen jatuh tempo dalam 7 hari ke depan.')
    ).toBeInTheDocument();
    expect(screen.getByText('H-7 Bersih')).toBeInTheDocument();
  });

  it('renders reassurance card when all bills are due beyond 7 days', () => {
    const nonUrgentBills = [
      {
        name: 'Asuransi Tahunan',
        target_amount: 3000000,
        allocated_amount: 3000000,
        target_date: '2026-10-30',
        days_until_due: 14,
      },
    ];
    render(<UpcomingBillsCard bills={nonUrgentBills} />);
    expect(screen.getByTestId('upcoming-bills-empty')).toBeInTheDocument();
    expect(screen.getByText('Semua Komitmen Aman')).toBeInTheDocument();
  });

  it('renders in-place action buttons and triggers callbacks with matching vault when provided', () => {
    const mockBills = [
      {
        name: 'Listrik & Air',
        target_amount: 500000,
        allocated_amount: 200000,
        target_date: '2026-09-21',
        days_until_due: 2,
      },
    ];
    const mockVaults: Vault[] = [
      {
        id: 'v-1',
        name: 'Listrik & Air',
        vault_type: 'FIXED_BILL',
        target_amount: 500000,
        allocated_amount: 200000,
        target_date: '2026-09-21',
        is_locked: false,
      },
    ];
    const onDepositVault = vi.fn();
    const onPayBillVault = vi.fn();

    render(
      <UpcomingBillsCard
        bills={mockBills}
        vaults={mockVaults}
        onDepositVault={onDepositVault}
        onPayBillVault={onPayBillVault}
      />
    );

    const alokasiBtn = screen.getByRole('button', { name: /Tambah dana ke Listrik & Air/i });
    const bayarBtn = screen.getByRole('button', { name: /Bayar tagihan Listrik & Air/i });
    expect(alokasiBtn).toBeInTheDocument();
    expect(bayarBtn).toBeInTheDocument();

    fireEvent.click(alokasiBtn);
    expect(onDepositVault).toHaveBeenCalledWith(mockVaults[0]);

    fireEvent.click(bayarBtn);
    expect(onPayBillVault).toHaveBeenCalledWith(mockVaults[0]);
  });

  it('D5/L2: hides bill paid in current period, formats date/rupiah, today wording, stacked layout', () => {
    const bills = [
      { name: 'Listrik PLN', target_amount: '150000.00', allocated_amount: '0.00', target_date: '2026-12-11', days_until_due: 0, vault_id: 'v-1' },
      { name: 'Internet', target_amount: 200000, allocated_amount: 0, target_date: '2026-12-11', days_until_due: 0, vault_id: 'v-2' },
    ] as any;
    const vaults: Vault[] = [
      { id: 'v-1', name: 'Listrik PLN', vault_type: 'FIXED_BILL', target_amount: 150000, allocated_amount: 0, target_date: '2027-01-11', is_locked: false, last_paid_at: '2026-12-11T10:00:00', last_paid_amount: 150000 },
      { id: 'v-2', name: 'Internet', vault_type: 'FIXED_BILL', target_amount: 200000, allocated_amount: 0, target_date: '2026-12-11', is_locked: false, last_paid_at: null, last_paid_amount: null },
    ];
    render(<UpcomingBillsCard bills={bills} vaults={vaults} onDepositVault={vi.fn()} onPayBillVault={vi.fn()} />);
    expect(screen.queryByText('Listrik PLN')).not.toBeInTheDocument();
    expect(screen.getByText('Internet')).toBeInTheDocument();
    expect(screen.getByText(/Jatuh tempo hari ini/)).toBeInTheDocument();
    expect(screen.queryByText(/0 hari lagi/)).not.toBeInTheDocument();
    expect(screen.getByText(/11 Des 2026/)).toBeInTheDocument();
    expect(screen.queryByText(/2026-12-11/)).not.toBeInTheDocument();
    expect(screen.getByText(/Target: Rp 200\.000/)).toBeInTheDocument();
    // L2: info and action rows stacked vertically, no nowrap shrink block
    const item = screen.getByText('Internet').closest('.flex-col');
    expect(item).not.toBeNull();
    expect(item?.className).not.toContain('whitespace-nowrap');
  });

  it('L2: string Decimal amount renders as Rp 150.000 not 150000.00', () => {
    const bills = [{ name: 'Listrik PLN', target_amount: '150000.00', allocated_amount: '0.00', target_date: '2026-12-11', days_until_due: 0 }] as any;
    render(<UpcomingBillsCard bills={bills} />);
    expect(screen.getByText(/Target: Rp 150\.000/)).toBeInTheDocument();
    expect(screen.queryByText(/150000\.00/)).not.toBeInTheDocument();
  });


  it('D5: next-period bill entering H-7 window is reminded again', () => {
    const bills = [
      { name: 'Listrik PLN', target_amount: 150000, allocated_amount: 0, target_date: '2027-01-11', days_until_due: 5, vault_id: 'v-1' },
    ];
    const vaults: Vault[] = [
      { id: 'v-1', name: 'Listrik PLN', vault_type: 'FIXED_BILL', target_amount: 150000, allocated_amount: 0, target_date: '2027-01-11', is_locked: false, last_paid_at: '2026-12-11T10:00:00', last_paid_amount: 150000 },
    ];
    render(<UpcomingBillsCard bills={bills} vaults={vaults} />);
    expect(screen.getByText('Listrik PLN')).toBeInTheDocument();
    expect(screen.getByText(/5 hari lagi/)).toBeInTheDocument();
  });


  it('matchVault: name fallback only when vault_id empty', () => {
    const vaults: Vault[] = [
      { id: 'v-1', name: 'Listrik PLN', vault_type: 'FIXED_BILL', target_amount: 150000, allocated_amount: 0, target_date: '2026-12-16', is_locked: false, last_paid_at: null },
    ];
    // vault_id terisi tapi tidak dikenal: jangan cocokkan lewat nama.
    const billsUnknownId = [
      { name: 'Listrik PLN', target_amount: 150000, allocated_amount: 0, target_date: '2026-12-16', days_until_due: 5, vault_id: 'v-unknown' },
    ];
    const { unmount } = render(<UpcomingBillsCard bills={billsUnknownId} vaults={vaults} onPayBillVault={vi.fn()} onDepositVault={vi.fn()} />);
    expect(screen.getByText('Listrik PLN')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Bayar tagihan/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Tambah dana/i })).not.toBeInTheDocument();
    unmount();
    // vault_id kosong: fallback nama tetap bekerja.
    const billsNoId = [
      { name: 'Listrik PLN', target_amount: 150000, allocated_amount: 0, target_date: '2026-12-16', days_until_due: 5 },
    ];
    render(<UpcomingBillsCard bills={billsNoId} vaults={vaults} onPayBillVault={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Bayar tagihan Listrik PLN/i })).toBeInTheDocument();
  });
});
