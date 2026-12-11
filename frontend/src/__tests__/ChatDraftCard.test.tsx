import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ChatDraftCard } from '../components/ChatDraftCard';
import { DraftSummary } from '../types/api';

describe('ChatDraftCard Component', () => {
  const sampleDraft: DraftSummary = {
    id: 'draft-123',
    action: 'expense',
    type: 'EXPENSE',
    amount: 18000,
    account_name: 'Tunai',
    category_name: 'Makanan & Minuman',
    description: 'Kopi susu',
    status: 'PENDING',
    warnings: [],
  };

  it('renders pending draft with balance-unchanged disclosure', () => {
    render(<ChatDraftCard draft={sampleDraft} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText(/Draf Transaksi/i)).toBeInTheDocument();
    expect(screen.getByText(/Menunggu konfirmasi/i)).toBeInTheDocument();
    expect(screen.getByText(/Rp\s*18[.,]000/)).toBeInTheDocument();
    expect(screen.getByText('Tunai')).toBeInTheDocument();
    expect(screen.getByText(/Saldo dan buku besar belum berubah/i)).toBeInTheDocument();
  });

  it('confirms the draft and shows recorded state', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<ChatDraftCard draft={sampleDraft} onConfirm={onConfirm} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /konfirmasi draf transaksi/i }));
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith('draft-123');
      expect(screen.getByText(/^Tercatat$/i)).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /konfirmasi draf transaksi/i })).not.toBeInTheDocument();
  });

  it('cancels the draft and shows cancelled state', async () => {
    const onCancel = vi.fn().mockResolvedValue(undefined);
    render(<ChatDraftCard draft={sampleDraft} onConfirm={vi.fn()} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: /batalkan draf transaksi/i }));
    await waitFor(() => {
      expect(onCancel).toHaveBeenCalledWith('draft-123');
      expect(screen.getByText(/^Dibatalkan$/i)).toBeInTheDocument();
    });
  });

  it('shows warnings and keeps pending state on confirm failure', async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error('network'));
    render(
      <ChatDraftCard
        draft={{ ...sampleDraft, warnings: ['Nominal besar: Rp 60.000.000.'] }}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByText(/Nominal besar/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /konfirmasi draf transaksi/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(screen.getByText(/Menunggu konfirmasi/i)).toBeInTheDocument();
  });
});
