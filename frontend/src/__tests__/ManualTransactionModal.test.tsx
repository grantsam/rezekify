import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ManualTransactionModal } from '../components/ManualTransactionModal';
import { Account, Vault } from '../types/api';
import * as apiClient from '../services/apiClient';

describe('ManualTransactionModal Component', () => {
  const mockAccounts: Account[] = [
    { id: 'acc-1', name: 'BCA Utama', account_type: 'BANK', current_balance: 1000000, is_active: true },
    { id: 'acc-2', name: 'GoPay', account_type: 'EWALLET', current_balance: 150000, is_active: true },
  ];

  const mockVaults: Vault[] = [
    {
      id: 'vault-1',
      name: 'Wifi Indihome',
      vault_type: 'FIXED_BILL',
      target_amount: 350000,
      allocated_amount: 350000,
      target_date: '2026-10-25',
      is_locked: true,
    },
    {
      id: 'vault-2',
      name: 'Dana Darurat',
      vault_type: 'SAVINGS',
      target_amount: 10000000,
      allocated_amount: 2000000,
      is_locked: false,
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders nothing when isOpen is false', () => {
    const { container } = render(
      <ManualTransactionModal isOpen={false} onClose={vi.fn()} onSuccess={vi.fn()} accounts={mockAccounts} />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders form inputs when isOpen is true', () => {
    render(
      <ManualTransactionModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} accounts={mockAccounts} />
    );

    expect(screen.getByText(/Tambah Transaksi Manual/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Nominal/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Keterangan Transaksi/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Pilih Rekening/i)).toBeInTheDocument();
  });

  it('submits manual expense successfully', async () => {
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({ id: 'tx-new' });
    const handleSuccess = vi.fn();
    const handleClose = vi.fn();

    render(
      <ManualTransactionModal isOpen={true} onClose={handleClose} onSuccess={handleSuccess} accounts={mockAccounts} />
    );

    fireEvent.change(screen.getByLabelText(/Nominal/i), { target: { value: '50000' } });
    fireEvent.change(screen.getByLabelText(/Keterangan Transaksi/i), { target: { value: 'Kopi Kenangan' } });
    fireEvent.change(screen.getByLabelText(/Pilih Rekening/i), { target: { value: 'acc-1' } });

    fireEvent.click(screen.getByRole('button', { name: /Simpan Transaksi/i }));

    await waitFor(() => {
      expect(apiFetchSpy).toHaveBeenCalledWith(
        '/transactions',
        expect.objectContaining({
          method: 'POST',
        })
      );
      const callArgs = apiFetchSpy.mock.calls[0][1] as any;
      const parsedBody = JSON.parse(callArgs.body);
      expect(parsedBody).toMatchObject({
        transaction_type: 'EXPENSE',
        amount: 50000,
        description: 'Kopi Kenangan',
        account_id: 'acc-1',
        source_channel: 'WEB_MANUAL',
      });
      expect(parsedBody.transaction_date).toBeDefined();
      expect(handleSuccess).toHaveBeenCalled();
      expect(handleClose).toHaveBeenCalled();
    });
  });

  it('renders accessible dialog and closes on Escape key', () => {
    const handleClose = vi.fn();
    render(
      <ManualTransactionModal isOpen={true} onClose={handleClose} onSuccess={vi.fn()} accounts={mockAccounts} />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'manual-modal-title');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it('renders in edit mode and submits via apiClient.updateTransaction', async () => {
    const mockTx = {
      id: 'tx-manual-edit-1',
      description: 'Makan Bakso',
      source_channel: 'WEB_MANUAL',
      transaction_date: '2026-09-20T10:00:00.000Z',
      ledger_entries: [
        { id: 'le-1', entry_type: 'CREDIT' as const, amount: 30000, account_id: 'acc-1' },
      ],
    };
    const updateSpy = vi.spyOn(apiClient, 'updateTransaction').mockResolvedValue(mockTx as any);
    const handleSuccess = vi.fn();
    const handleClose = vi.fn();

    render(
      <ManualTransactionModal
        isOpen={true}
        onClose={handleClose}
        onSuccess={handleSuccess}
        accounts={mockAccounts}
        transaction={mockTx as any}
      />
    );

    expect(screen.getByText('Ubah Transaksi')).toBeInTheDocument();
    expect(screen.getByDisplayValue('30000')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Makan Bakso')).toBeInTheDocument();

    const descInput = screen.getByLabelText(/Keterangan Transaksi/i);
    fireEvent.change(descInput, { target: { value: 'Makan Bakso Urat' } });

    fireEvent.click(screen.getByRole('button', { name: /Simpan Perubahan/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        'tx-manual-edit-1',
        expect.objectContaining({
          description: 'Makan Bakso Urat',
          amount: 30000,
        })
      );
      expect(handleSuccess).toHaveBeenCalled();
      expect(handleClose).toHaveBeenCalled();
    });
  });

  it('enforces WCAG AA minimum 38px touch targets and ARIA radio semantics on transaction type buttons', () => {
    render(
      <ManualTransactionModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} accounts={mockAccounts} />
    );

    const expenseBtn = screen.getByRole('radio', { name: 'Pengeluaran' });
    const incomeBtn = screen.getByRole('radio', { name: 'Pemasukan' });
    const transferBtn = screen.getByRole('radio', { name: 'Transfer' });

    expect(expenseBtn).toHaveClass('min-h-[38px]');
    expect(incomeBtn).toHaveClass('min-h-[38px]');
    expect(transferBtn).toHaveClass('min-h-[38px]');

    expect(expenseBtn).toHaveAttribute('aria-checked', 'true');
    expect(incomeBtn).toHaveAttribute('aria-checked', 'false');
    expect(transferBtn).toHaveAttribute('aria-checked', 'false');
  });

  it('allows changing account and category via HeroUI Select dropdowns', async () => {
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({ id: 'tx-new-2' });
    const handleSuccess = vi.fn();
    const mockCategories = [
      { id: 'cat-makan', name: 'Makanan & Minuman', category_type: 'EXPENSE' as const },
    ];

    render(
      <ManualTransactionModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={handleSuccess}
        accounts={mockAccounts}
        categories={mockCategories}
      />
    );

    fireEvent.change(screen.getByLabelText(/Nominal/i), { target: { value: '25000' } });
    fireEvent.change(screen.getByLabelText(/Keterangan Transaksi/i), { target: { value: 'Beli Jus' } });

    // Open Account dropdown and select GoPay (acc-2)
    const accountSelect = screen.getByRole('combobox', { name: /Pilih Rekening/i });
    fireEvent.click(accountSelect);
    const gopayOption = screen.getByRole('option', { name: /GoPay/i });
    fireEvent.click(gopayOption);

    // Open Category dropdown and select Makanan & Minuman
    const categorySelect = screen.getByRole('combobox', { name: /Kategori/i });
    fireEvent.click(categorySelect);
    const catOption = screen.getByRole('option', { name: /Makanan & Minuman/i });
    fireEvent.click(catOption);

    fireEvent.click(screen.getByRole('button', { name: /Simpan Transaksi/i }));

    await waitFor(() => {
      expect(apiFetchSpy).toHaveBeenCalledWith(
        '/transactions',
        expect.objectContaining({
          method: 'POST',
        })
      );
      const callArgs = apiFetchSpy.mock.calls[0][1] as any;
      const parsedBody = JSON.parse(callArgs.body);
      expect(parsedBody).toMatchObject({
        transaction_type: 'EXPENSE',
        amount: 25000,
        description: 'Beli Jus',
        account_id: 'acc-2',
        category_id: 'cat-makan',
      });
    });
  });

  it('renders vault dropdown for FIXED_BILL vaults when type is EXPENSE', () => {
    render(
      <ManualTransactionModal
        isOpen={true}
        onClose={vi.fn()}
        accounts={mockAccounts}
        vaults={mockVaults}
      />
    );

    expect(screen.getByLabelText(/Hubungkan ke Pos Tagihan/i)).toBeInTheDocument();
    // Dana Darurat (SAVINGS) must NOT be listed
    expect(screen.queryByText(/Dana Darurat/i)).not.toBeInTheDocument();
  });

  it('submits manual expense with selected vault_id', async () => {
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({ id: 'tx-new' });
    render(
      <ManualTransactionModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        accounts={mockAccounts}
        vaults={mockVaults}
      />
    );

    fireEvent.change(screen.getByLabelText(/Nominal/i), { target: { value: '350000' } });
    fireEvent.change(screen.getByLabelText(/Keterangan Transaksi/i), { target: { value: 'Tagihan Indihome' } });
    fireEvent.change(screen.getByLabelText(/Pilih Rekening/i), { target: { value: 'acc-1' } });
    fireEvent.change(screen.getByLabelText(/Hubungkan ke Pos Tagihan/i), { target: { value: 'vault-1' } });

    fireEvent.click(screen.getByRole('button', { name: /Simpan Transaksi/i }));

    await waitFor(() => {
      const callArgs = apiFetchSpy.mock.calls[0][1] as any;
      const parsedBody = JSON.parse(callArgs.body);
      expect(parsedBody.vault_id).toBe('vault-1');
    });
  });

  it('does not auto-match vault when description only contains stop words like bayar or tagihan', async () => {
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({ id: 'tx-new' });
    const vaultsWithStopWord: Vault[] = [
      {
        id: 'vault-listrik',
        name: 'Tagihan Listrik',
        vault_type: 'FIXED_BILL',
        target_amount: 200000,
        allocated_amount: 200000,
        is_locked: false,
      },
    ];

    render(
      <ManualTransactionModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        accounts={mockAccounts}
        vaults={vaultsWithStopWord}
      />
    );

    fireEvent.change(screen.getByLabelText(/Nominal/i), { target: { value: '50000' } });
    fireEvent.change(screen.getByLabelText(/Keterangan Transaksi/i), { target: { value: 'bayar tagihan' } });
    fireEvent.click(screen.getByRole('button', { name: /Simpan Transaksi/i }));

    await waitFor(() => {
      const callArgs = apiFetchSpy.mock.calls[0][1] as any;
      const parsedBody = JSON.parse(callArgs.body);
      expect(parsedBody.vault_id).toBeUndefined();
    });
  });

  it('respects manual deselection of vault and does not auto-match again on description change', async () => {
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({ id: 'tx-new' });
    render(
      <ManualTransactionModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        accounts={mockAccounts}
        vaults={mockVaults}
      />
    );

    fireEvent.change(screen.getByLabelText(/Nominal/i), { target: { value: '350000' } });
    // First trigger auto-match on Wifi
    fireEvent.change(screen.getByLabelText(/Keterangan Transaksi/i), { target: { value: 'Wifi' } });

    // User manually deselects the vault
    const vaultCombobox = screen.getByRole('combobox', { name: /Hubungkan ke Pos Tagihan/i });
    fireEvent.click(vaultCombobox);
    const noneOption = screen.getByRole('option', { name: /Tidak dihubungkan/i });
    fireEvent.click(noneOption);

    // User changes description further
    fireEvent.change(screen.getByLabelText(/Keterangan Transaksi/i), { target: { value: 'Wifi Indihome Rumah' } });
    fireEvent.click(screen.getByRole('button', { name: /Simpan Transaksi/i }));

    await waitFor(() => {
      const callArgs = apiFetchSpy.mock.calls[0][1] as any;
      const parsedBody = JSON.parse(callArgs.body);
      expect(parsedBody.vault_id).toBeUndefined();
    });
  });

  it('renders GPU layoutId pill inside active transaction type radio button without inline left/width styles', () => {
    render(
      <ManualTransactionModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} accounts={mockAccounts} />
    );

    const radiogroup = screen.getByRole('radiogroup', { name: /Tipe Transaksi/i });
    const expenseBtn = screen.getByRole('radio', { name: 'Pengeluaran' });
    const incomeBtn = screen.getByRole('radio', { name: 'Pemasukan' });
    const transferBtn = screen.getByRole('radio', { name: 'Transfer' });

    expect(radiogroup.querySelector('[style*="left:"]')).toBeNull();
    expect(radiogroup.querySelector('[style*="width:"]')).toBeNull();
    expect(expenseBtn.querySelector('[data-testid="manual-tx-type-pill"]')).not.toBeNull();
    expect(incomeBtn.querySelector('[data-testid="manual-tx-type-pill"]')).toBeNull();
    expect(transferBtn.querySelector('[data-testid="manual-tx-type-pill"]')).toBeNull();

    fireEvent.click(incomeBtn);
    expect(incomeBtn).toHaveAttribute('aria-checked', 'true');
    expect(incomeBtn.querySelector('[data-testid="manual-tx-type-pill"]')).not.toBeNull();
    expect(expenseBtn.querySelector('[data-testid="manual-tx-type-pill"]')).toBeNull();
    expect(radiogroup.querySelector('[style*="left:"]')).toBeNull();
    expect(radiogroup.querySelector('[style*="width:"]')).toBeNull();

    fireEvent.click(transferBtn);
    expect(transferBtn).toHaveAttribute('aria-checked', 'true');
    expect(transferBtn.querySelector('[data-testid="manual-tx-type-pill"]')).not.toBeNull();
    expect(incomeBtn.querySelector('[data-testid="manual-tx-type-pill"]')).toBeNull();
  });
});
