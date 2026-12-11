import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PayBillModal } from '../components/PayBillModal';
import { ToastProvider } from '../context/ToastContext';
import { payBillVault } from '../services/apiClient';
import { Account, Vault } from '../types/api';

vi.mock('../services/apiClient', () => ({
  payBillVault: vi.fn(),
}));

describe('PayBillModal toast D5', () => {
  it('shows "Tagihan <nama> lunas. Jatuh tempo berikutnya <tgl>." after paying', async () => {
    vi.mocked(payBillVault).mockResolvedValue({
      vault: {
        id: 'v-1', name: 'Listrik PLN', vault_type: 'FIXED_BILL',
        target_amount: 150000, allocated_amount: 0, target_date: '2027-01-11',
        is_locked: false, last_paid_at: '2026-12-11T10:00:00', last_paid_amount: 150000,
      },
      transaction: { id: 'tx-1', source_channel: 'WEB_MANUAL' },
    } as any);
    const vault: Vault = {
      id: 'v-1', name: 'Listrik PLN', vault_type: 'FIXED_BILL',
      target_amount: 150000, allocated_amount: 150000, target_date: '2026-12-11',
      is_locked: false,
    };
    const accounts: Account[] = [
      { id: 'acc-1', name: 'BCA Utama', account_type: 'BANK', current_balance: 1000000, is_active: true },
    ];
    render(
      <ToastProvider>
        <PayBillModal isOpen onClose={vi.fn()} onSuccess={vi.fn()} vault={vault} accounts={accounts} />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Bayar Sekarang|Bayar Tagihan/i }));
    await waitFor(() => {
      expect(screen.getByText('Tagihan Listrik PLN lunas. Jatuh tempo berikutnya 11 Jan 2027.')).toBeInTheDocument();
    });
  });
});
