import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AccountModal } from '../components/AccountModal';
import { DepositVaultModal } from '../components/DepositVaultModal';
import { PayBillModal } from '../components/PayBillModal';
import { SettingsModal } from '../components/SettingsModal';
import { VaultModal } from '../components/VaultModal';
import { ManualTransactionModal } from '../components/ManualTransactionModal';
import { TransactionsTable } from '../components/TransactionsTable';
import { Account, Transaction, Vault } from '../types/api';
import * as apiClient from '../services/apiClient';

vi.mock('@heroui/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@heroui/react')>();
  const MockModal = React.forwardRef<HTMLDivElement, { isOpen: boolean; children: React.ReactNode }>(
    ({ isOpen, children }, _ref) => (
      <div data-testid="heroui-modal" data-open={String(isOpen)}>
        {children}
      </div>
    )
  );
  const MockModalContent = ({
    children,
  }: {
    children: React.ReactNode | ((onClose: () => void) => React.ReactNode);
  }) => (
    <div data-testid="heroui-modal-content">
      {typeof children === 'function' ? children(() => {}) : children}
    </div>
  );
  const MockSection = ({ children, ...rest }: any) => <div {...rest}>{children}</div>;
  return {
    ...actual,
    Modal: MockModal,
    ModalContent: MockModalContent,
    ModalHeader: MockSection,
    ModalBody: MockSection,
    ModalFooter: MockSection,
  };
});

describe('ModalExitLifecycle', () => {
  const mockAccount: Account = {
    id: 'acc-1',
    name: 'BCA Prioritas',
    account_type: 'BANK',
    current_balance: 15000000,
    is_active: true,
  };

  const mockAccounts: Account[] = [mockAccount];

  const mockSavingsVault: Vault = {
    id: 'vault-sav-1',
    name: 'Dana Darurat',
    vault_type: 'SAVINGS',
    target_amount: 5000000,
    allocated_amount: 1000000,
    is_locked: false,
  };

  const mockBillVault: Vault = {
    id: 'vault-bill-1',
    name: 'Internet IndiHome',
    vault_type: 'FIXED_BILL',
    target_amount: 450000,
    allocated_amount: 450000,
    target_date: '2026-10-25',
    is_locked: true,
  };

  const mockTransaction: Transaction = {
    id: 'tx-1',
    description: 'Makan Siang Soto',
    source_channel: 'WEB_MANUAL',
    transaction_date: '2026-09-20T10:00:00.000Z',
    ledger_entries: [
      { id: 'le-1', entry_type: 'CREDIT', amount: 30000, account_id: 'acc-1' },
    ],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(apiClient, 'getSettings').mockResolvedValue({
      telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
      ai: {
        is_custom_ai_enabled: false,
        provider: 'SYSTEM',
        protocol: null,
        base_url: null,
        model: 'gemini-2.5-flash',
        has_api_key: false,
        key_hint: null,
      },
      profile: {
        id: 'usr-1',
        email: 'user@rezekify.local',
        full_name: 'Pengguna Rezekify',
        monthly_cycle_day: 1,
        safe_runway_threshold: 30000,
      },
    });
  });

  it('AccountModal returns null initially when closed, then latches edit state during exit transition', () => {
    const { container, rerender } = render(
      <AccountModal isOpen={false} onClose={vi.fn()} onSuccess={vi.fn()} accountToEdit={null} />
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <AccountModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} accountToEdit={mockAccount} />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'true');
    expect(screen.getByText('Ubah Rekening')).toBeInTheDocument();

    rerender(
      <AccountModal isOpen={false} onClose={vi.fn()} onSuccess={vi.fn()} accountToEdit={null} />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'false');
    expect(screen.getByText('Ubah Rekening')).toBeInTheDocument();
    expect(screen.queryByText('Tambah Rekening')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Nama Rekening/i)).toHaveValue('BCA Prioritas');
  });

  it('DepositVaultModal returns null when closed or vault is null, then latches vault during exit', () => {
    const { container: closedContainer } = render(
      <DepositVaultModal
        isOpen={false}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        vault={mockSavingsVault}
        accounts={mockAccounts}
      />
    );
    expect(closedContainer.firstChild).toBeNull();

    const { container, rerender } = render(
      <DepositVaultModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        vault={null}
        accounts={mockAccounts}
      />
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <DepositVaultModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        vault={mockSavingsVault}
        accounts={mockAccounts}
      />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'true');
    expect(screen.getByText(/Tambah Dana ke Dana Darurat/i)).toBeInTheDocument();

    rerender(
      <DepositVaultModal
        isOpen={false}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        vault={null}
        accounts={mockAccounts}
      />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'false');
    expect(screen.getByText(/Tambah Dana ke Dana Darurat/i)).toBeInTheDocument();
  });

  it('PayBillModal returns null when closed or vault is null, then latches vault during exit', () => {
    const { container: closedContainer } = render(
      <PayBillModal
        isOpen={false}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        vault={mockBillVault}
        accounts={mockAccounts}
      />
    );
    expect(closedContainer.firstChild).toBeNull();

    const { container, rerender } = render(
      <PayBillModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        vault={null}
        accounts={mockAccounts}
      />
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <PayBillModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        vault={mockBillVault}
        accounts={mockAccounts}
      />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'true');
    expect(screen.getByText(/Bayar Tagihan: Internet IndiHome/i)).toBeInTheDocument();

    rerender(
      <PayBillModal
        isOpen={false}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        vault={null}
        accounts={mockAccounts}
      />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'false');
    expect(screen.getByText(/Bayar Tagihan: Internet IndiHome/i)).toBeInTheDocument();
  });

  it('SettingsModal returns null initially when closed, then stays mounted on close for exit transition', async () => {
    const { container, rerender } = render(
      <SettingsModal isOpen={false} onClose={vi.fn()} />
    );
    expect(container.firstChild).toBeNull();

    rerender(<SettingsModal isOpen={true} onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'true');
      expect(screen.getByText('Pengaturan Akun & Sistem')).toBeInTheDocument();
    });

    rerender(<SettingsModal isOpen={false} onClose={vi.fn()} />);
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'false');
    expect(screen.getByText('Pengaturan Akun & Sistem')).toBeInTheDocument();
  });

  it('VaultModal in edit mode returns null when vault is null, then latches vault during exit', () => {
    const { container, rerender } = render(
      <VaultModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} mode="edit" vault={null} />
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <VaultModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        mode="edit"
        vault={mockSavingsVault}
      />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'true');
    expect(screen.getByText('Ubah Pos Dana')).toBeInTheDocument();
    expect(screen.getByLabelText(/Nama Pos Dana/i)).toHaveValue('Dana Darurat');

    rerender(
      <VaultModal isOpen={false} onClose={vi.fn()} onSuccess={vi.fn()} mode="edit" vault={null} />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'false');
    expect(screen.getByText('Ubah Pos Dana')).toBeInTheDocument();
    expect(screen.getByLabelText(/Nama Pos Dana/i)).toHaveValue('Dana Darurat');
  });

  it('ManualTransactionModal in edit mode returns null when transaction is null, then latches transaction during exit', () => {
    const { container, rerender } = render(
      <ManualTransactionModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        accounts={mockAccounts}
        mode="edit"
        transaction={null}
      />
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <ManualTransactionModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        accounts={mockAccounts}
        mode="edit"
        transaction={mockTransaction}
      />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'true');
    expect(screen.getByText('Ubah Transaksi')).toBeInTheDocument();
    expect(screen.getByLabelText(/Keterangan Transaksi/i)).toHaveValue('Makan Siang Soto');

    rerender(
      <ManualTransactionModal
        isOpen={false}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        accounts={mockAccounts}
        mode="edit"
        transaction={null}
      />
    );
    expect(screen.getByTestId('heroui-modal')).toHaveAttribute('data-open', 'false');
    expect(screen.getByText('Ubah Transaksi')).toBeInTheDocument();
    expect(screen.getByLabelText(/Keterangan Transaksi/i)).toHaveValue('Makan Siang Soto');
  });

  it('TransactionsTable delete confirmation modal retains transaction description while closing', () => {
    const handleDelete = vi.fn();
    render(
      <TransactionsTable
        transactions={[mockTransaction]}
        onDelete={handleDelete}
      />
    );

    const deleteButtons = screen.getAllByRole('button', { name: /Hapus transaksi/i });
    fireEvent.click(deleteButtons[0]);

    const modal = screen.getByTestId('heroui-modal');
    expect(modal).toHaveAttribute('data-open', 'true');
    expect(within(modal).getByText(/Makan Siang Soto/)).toBeInTheDocument();

    fireEvent.click(within(modal).getByRole('button', { name: 'Batal' }));
    expect(modal).toHaveAttribute('data-open', 'false');
    expect(within(modal).getByText(/Makan Siang Soto/)).toBeInTheDocument();
    expect(handleDelete).not.toHaveBeenCalled();

    fireEvent.click(deleteButtons[0]);
    expect(modal).toHaveAttribute('data-open', 'true');
    fireEvent.click(within(modal).getByRole('button', { name: /Hapus Transaksi/i }));
    expect(handleDelete).toHaveBeenCalledWith('tx-1');
    expect(modal).toHaveAttribute('data-open', 'false');
    expect(within(modal).getByText(/Makan Siang Soto/)).toBeInTheDocument();
  });

  it('SettingsModal keeps BYOK model and key list wrappers mounted with empty:hidden during 1 -> 0 exit', async () => {
    render(<SettingsModal isOpen={true} onClose={vi.fn()} />);

    const aiTab = await screen.findByRole('button', { name: /Asisten AI & Kunci Pribadi/i });
    fireEvent.click(aiTab);
    fireEvent.click(screen.getByRole('button', { name: /Kunci API Pribadi/i }));

    // Add 1 model and delete it (1 -> 0)
    fireEvent.change(screen.getByLabelText(/Nama Model/i), { target: { value: 'gpt-4o-mini' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Model/i }));
    expect(screen.getByText('gpt-4o-mini')).toBeInTheDocument();

    const modelsWrapper = screen.getByText('gpt-4o-mini').closest('div.flex.flex-wrap.gap-2');
    expect(modelsWrapper).not.toBeNull();
    expect(modelsWrapper).toHaveClass('empty:hidden');

    fireEvent.click(screen.getByRole('button', { name: /Hapus model gpt-4o-mini/i }));
    await waitFor(() => {
      expect(screen.queryByText('gpt-4o-mini')).not.toBeInTheDocument();
    });
    expect(modelsWrapper?.isConnected).toBe(true);
    expect(modelsWrapper?.children.length).toBe(0);

    // Add 1 API key and delete it (1 -> 0) with inline confirmation
    fireEvent.change(screen.getByLabelText(/Label Kunci/i), { target: { value: 'SingleKey' } });
    fireEvent.change(screen.getByLabelText(/Kunci API/i), { target: { value: 'sk-single-1234' } });
    fireEvent.click(screen.getByRole('button', { name: /Tambah Kunci/i }));
    expect(screen.getByText('SingleKey')).toBeInTheDocument();

    const keysWrapper = screen.getByText('SingleKey').closest('div.space-y-2');
    expect(keysWrapper).not.toBeNull();
    expect(keysWrapper).toHaveClass('empty:hidden');

    fireEvent.click(screen.getByRole('button', { name: /Hapus SingleKey/i }));
    fireEvent.click(screen.getByRole('button', { name: /Ya, Hapus Kunci/i }));
    await waitFor(() => {
      expect(screen.queryByText('SingleKey')).not.toBeInTheDocument();
    });
    expect(keysWrapper?.isConnected).toBe(true);
    expect(keysWrapper?.children.length).toBe(0);
  });
});
