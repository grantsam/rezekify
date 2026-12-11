import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { RecentTransactionsCard } from '../components/RecentTransactionsCard';
import { Transaction } from '../types/api';

describe('RecentTransactionsCard Component', () => {
  const sampleTransactions: Transaction[] = [
    {
      id: 'tx-1',
      description: 'Makan Nasi Padang',
      source_channel: 'WEB_MANUAL',
      amount: 35000,
      type: 'EXPENSE',
      category_name: 'Makanan',
      account_name: 'BCA',
      transaction_date: new Date().toISOString(),
      created_at: new Date().toISOString(),
    },
    {
      id: 'tx-2',
      description: 'Transfer Gaji',
      source_channel: 'WEB_MANUAL',
      amount: 5000000,
      type: 'INCOME',
      category_name: 'Gaji',
      account_name: 'BCA',
      transaction_date: new Date().toISOString(),
      created_at: new Date().toISOString(),
    },
  ];

  it('renders title, transaction list with formatted amounts, and view all button', () => {
    const handleViewAll = vi.fn();
    render(<RecentTransactionsCard transactions={sampleTransactions} isLoading={false} onViewAll={handleViewAll} />);

    expect(screen.getByText('Transaksi Terakhir')).toBeInTheDocument();
    expect(screen.getByText('Makan Nasi Padang')).toBeInTheDocument();
    expect(screen.getByText('Transfer Gaji')).toBeInTheDocument();
    const expenseEl = screen.getByText(/- Rp\s*35[.,]000/);
    const incomeEl = screen.getByText(/\+ Rp\s*5[.,]000[.,]000/);
    expect(expenseEl).toBeInTheDocument();
    expect(expenseEl).toHaveClass('tabular-nums');
    expect(incomeEl).toBeInTheDocument();
    expect(incomeEl).toHaveClass('tabular-nums');

    const viewAllBtn = screen.getByRole('button', { name: /Lihat Semua/i });
    fireEvent.click(viewAllBtn);
    expect(handleViewAll).toHaveBeenCalledTimes(1);
  });

  it('renders friendly empty state when no transactions exist', () => {
    render(<RecentTransactionsCard transactions={[]} isLoading={false} onViewAll={vi.fn()} />);
    expect(screen.getByText(/belum ada transaksi/i)).toBeInTheDocument();
  });

  it('calls onOpenTransaction with the tapped transaction', () => {
    const handleOpen = vi.fn();
    render(<RecentTransactionsCard transactions={sampleTransactions} onOpenTransaction={handleOpen} />);

    fireEvent.click(screen.getByText('Makan Nasi Padang'));

    expect(handleOpen).toHaveBeenCalledTimes(1);
    expect(handleOpen.mock.calls[0][0].id).toBe('tx-1');
  });

  it('infers income from ledger entries when type is missing', () => {
    const withoutType: Transaction[] = [
      {
        id: 'tx-3',
        description: 'Setoran Klien',
        source_channel: 'TELEGRAM',
        amount: 750000,
        transaction_date: new Date().toISOString(),
        ledger_entries: [
          { id: 'le-1', account_id: 'acc-1', entry_type: 'DEBIT', amount: 750000 },
          { id: 'le-2', entry_type: 'CREDIT', amount: 750000 },
        ],
      },
    ];
    render(<RecentTransactionsCard transactions={withoutType} />);

    // A DEBIT account entry means money entered the account -> income
    expect(screen.getByText(/\+ Rp\s*750[.,]000/)).toBeInTheDocument();
  });

  it('L1: list starts at top (justify-start, no my-auto centering)', () => {
    const { container } = render(<RecentTransactionsCard transactions={sampleTransactions} />);
    const list = screen.getByText('Makan Nasi Padang').closest('.divide-y') as HTMLElement;
    expect(list.className).not.toContain('my-auto');
    const content = list.parentElement as HTMLElement;
    expect(content.className).toContain('justify-start');
    expect(content.className).not.toContain('justify-center');
    expect(container.querySelector('.justify-center.py-4')).toBeNull();
  });

});
