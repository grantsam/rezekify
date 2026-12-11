import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AccountModal } from '../components/AccountModal';
import { Account } from '../types/api';
import * as apiClient from '../services/apiClient';
import { ToastProvider } from '../context/ToastContext';

describe('AccountModal Component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders nothing when isOpen is false', () => {
    const { container } = render(
      <AccountModal isOpen={false} onClose={vi.fn()} onSuccess={vi.fn()} />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders all form fields when isOpen is true', () => {
    render(<AccountModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} />);

    expect(screen.getByText(/Tambah Rekening/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Nama Rekening/i)).toBeInTheDocument();
    expect(screen.getByText(/Tipe Rekening/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Saldo Awal/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simpan Rekening/i })).toBeInTheDocument();
  });

  it('submits account creation successfully with selected account type and balance', async () => {
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({
      id: 'acc-new-1',
      name: 'Bank Mandiri',
      account_type: 'BANK',
      current_balance: 500000,
      is_active: true,
    });
    const handleSuccess = vi.fn().mockResolvedValue(undefined);
    const handleClose = vi.fn();

    render(<AccountModal isOpen={true} onClose={handleClose} onSuccess={handleSuccess} />);

    fireEvent.change(screen.getByLabelText(/Nama Rekening/i), {
      target: { value: 'Bank Mandiri' },
    });

    // Switch account type to BANK (or click button)
    const bankButton = screen.getByRole('radio', { name: /Bank/i });
    fireEvent.click(bankButton);

    fireEvent.change(screen.getByLabelText(/Saldo Awal/i), {
      target: { value: '500000' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Simpan Rekening/i }));

    await waitFor(() => {
      expect(apiFetchSpy).toHaveBeenCalledWith(
        '/accounts',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            name: 'Bank Mandiri',
            account_type: 'BANK',
            initial_balance: 500000,
          }),
        })
      );
      expect(handleSuccess).toHaveBeenCalled();
      expect(handleClose).toHaveBeenCalled();
    });
  });

  it('displays error alert when account creation fails', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockRejectedValue(new Error('Nama akun sudah ada'));
    const handleSuccess = vi.fn();
    const handleClose = vi.fn();

    render(<AccountModal isOpen={true} onClose={handleClose} onSuccess={handleSuccess} />);

    fireEvent.change(screen.getByLabelText(/Nama Rekening/i), {
      target: { value: 'BCA' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Simpan Rekening/i }));

    await waitFor(() => {
      expect(screen.getByText(/Nama akun sudah ada/i)).toBeInTheDocument();
    });

    expect(handleSuccess).not.toHaveBeenCalled();
    expect(handleClose).not.toHaveBeenCalled();
  });

  it('shows loading indicator and disables submit button during request', async () => {
    let resolvePromise: (val: any) => void;
    const promise = new Promise((resolve) => {
      resolvePromise = resolve;
    });
    vi.spyOn(apiClient, 'apiFetch').mockReturnValue(promise as any);

    render(<AccountModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} />);

    fireEvent.change(screen.getByLabelText(/Nama Rekening/i), {
      target: { value: 'Dana Dompet' },
    });
    const submitBtn = screen.getByRole('button', { name: /Simpan Rekening/i });
    fireEvent.click(submitBtn);

    expect(submitBtn).toBeDisabled();
    expect(screen.getByTestId('submit-loading-spinner')).toBeInTheDocument();

    resolvePromise!({ id: 'acc-new' });
    await waitFor(() => {
      expect(submitBtn).not.toBeDisabled();
    });
  });

  it('renders accessible dialog and closes on Escape key', () => {
    const handleClose = vi.fn();
    render(<AccountModal isOpen={true} onClose={handleClose} onSuccess={vi.fn()} />);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'account-modal-title');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it('pre-populates fields and disables balance in edit mode', () => {
    const mockAccount: Account = {
      id: 'acc-edit-1',
      name: 'BCA Prioritas',
      account_type: 'BANK',
      current_balance: 15000000,
      is_active: true,
    };

    render(
      <AccountModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        accountToEdit={mockAccount}
      />
    );

    expect(screen.getByText(/Ubah Rekening/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Nama Rekening/i)).toHaveValue('BCA Prioritas');
    expect(screen.getByLabelText(/Saldo Saat Ini/i)).toBeDisabled();
    expect(screen.getByDisplayValue(/15\.000\.000/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simpan Perubahan/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Nonaktifkan Rekening/i })).toBeInTheDocument();
  });

  it('submits form in edit mode calling updateAccount and invoking onSuccess', async () => {
    const updateSpy = vi.spyOn(apiClient, 'updateAccount').mockResolvedValue({
      id: 'acc-edit-1',
      name: 'BCA Platinum',
      account_type: 'BANK',
      current_balance: 15000000,
      is_active: true,
    });
    const handleSuccess = vi.fn().mockResolvedValue(undefined);
    const handleClose = vi.fn();

    const mockAccount: Account = {
      id: 'acc-edit-1',
      name: 'BCA Prioritas',
      account_type: 'BANK',
      current_balance: 15000000,
      is_active: true,
    };

    render(
      <AccountModal
        isOpen={true}
        onClose={handleClose}
        onSuccess={handleSuccess}
        accountToEdit={mockAccount}
      />
    );

    fireEvent.change(screen.getByLabelText(/Nama Rekening/i), {
      target: { value: 'BCA Platinum' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Simpan Perubahan/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith('acc-edit-1', {
        name: 'BCA Platinum',
        account_type: 'BANK',
      });
      expect(handleSuccess).toHaveBeenCalled();
      expect(handleClose).toHaveBeenCalled();
    });
  });

  it('triggers confirmation and deactivates account via deactivateAccount', async () => {
    const deactivateSpy = vi.spyOn(apiClient, 'deactivateAccount').mockResolvedValue({
      detail: 'Rekening berhasil dinonaktifkan.',
    });
    const handleSuccess = vi.fn().mockResolvedValue(undefined);
    const handleClose = vi.fn();

    const mockAccount: Account = {
      id: 'acc-edit-1',
      name: 'BCA Prioritas',
      account_type: 'BANK',
      current_balance: 15000000,
      is_active: true,
    };

    render(
      <AccountModal
        isOpen={true}
        onClose={handleClose}
        onSuccess={handleSuccess}
        accountToEdit={mockAccount}
      />
    );

    const deactivateBtn = screen.getByRole('button', { name: /Nonaktifkan Rekening/i });
    fireEvent.click(deactivateBtn);

    expect(screen.getByText(/Konfirmasi Penonaktifan Rekening/i)).toBeInTheDocument();

    const confirmBtn = screen.getByRole('button', { name: /Nonaktifkan Rekening/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(deactivateSpy).toHaveBeenCalledWith('acc-edit-1');
      expect(handleSuccess).toHaveBeenCalled();
      expect(handleClose).toHaveBeenCalled();
    });
  });

  it('renders LIABILITY option in account type selection with CreditCard icon', () => {
    render(<AccountModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} />);

    const liabilityButton = screen.getByRole('radio', { name: /PayLater \/ Kredit/i });
    expect(liabilityButton).toBeInTheDocument();
    expect(liabilityButton.querySelector('svg')).toBeInTheDocument();
  });

  it('adapts initial balance label and placeholder when LIABILITY is selected', () => {
    render(<AccountModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} />);

    const liabilityButton = screen.getByRole('radio', { name: /PayLater \/ Kredit/i });
    fireEvent.click(liabilityButton);

    expect(screen.getByLabelText(/Saldo Tagihan Awal \(Rp\)/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Contoh: 750000')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Contoh: BCA Card, SpayLater, Kredivo')).toBeInTheDocument();
    expect(screen.getByText('Nominal tagihan atau cicilan berjalan saat ini (Rp)')).toBeInTheDocument();
  });

  it('submits account creation with LIABILITY account_type', async () => {
    const apiFetchSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValue({
      id: 'acc-liability-1',
      name: 'SpayLater',
      account_type: 'LIABILITY',
      current_balance: 750000,
      is_active: true,
    });
    const handleSuccess = vi.fn().mockResolvedValue(undefined);
    const handleClose = vi.fn();

    render(<AccountModal isOpen={true} onClose={handleClose} onSuccess={handleSuccess} />);

    const liabilityButton = screen.getByRole('radio', { name: /PayLater \/ Kredit/i });
    fireEvent.click(liabilityButton);

    fireEvent.change(screen.getByLabelText(/Nama Rekening/i), {
      target: { value: 'SpayLater' },
    });

    fireEvent.change(screen.getByLabelText(/Saldo Tagihan Awal \(Rp\)/i), {
      target: { value: '750000' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Simpan Rekening/i }));

    await waitFor(() => {
      expect(apiFetchSpy).toHaveBeenCalledWith(
        '/accounts',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            name: 'SpayLater',
            account_type: 'LIABILITY',
            initial_balance: 750000,
          }),
        })
      );
      expect(handleSuccess).toHaveBeenCalled();
      expect(handleClose).toHaveBeenCalled();
    });
  });

  it('loads existing LIABILITY account into edit mode correctly', () => {
    const mockLiabilityAccount: Account = {
      id: 'acc-edit-liability',
      name: 'Kredivo',
      account_type: 'LIABILITY',
      current_balance: 1250000,
      is_active: true,
    };

    render(
      <AccountModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        accountToEdit={mockLiabilityAccount}
      />
    );

    expect(screen.getByText(/Ubah Rekening/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Nama Rekening/i)).toHaveValue('Kredivo');
    const liabilityRadio = screen.getByRole('radio', { name: /PayLater \/ Kredit/i });
    expect(liabilityRadio).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText(/Saldo Saat Ini/i)).toBeDisabled();
    expect(screen.getByDisplayValue(/1\.250\.000/)).toBeInTheDocument();
  });

  it('shows deactivate warning with formatted balance and account name, danger confirm button', () => {
    const mockAccount: Account = {
      id: 'acc-edit-1',
      name: 'BCA Prioritas',
      account_type: 'BANK',
      current_balance: 15000000,
      is_active: true,
    };

    render(
      <AccountModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} accountToEdit={mockAccount} />
    );

    fireEvent.click(screen.getByRole('button', { name: /Nonaktifkan Rekening/i }));

    expect(
      screen.getByText(
        'Saldo Rp 15.000.000 di rekening BCA Prioritas tidak akan dihitung lagi di Total Dana dan Saldo Bebas Pakai. Riwayat transaksi tetap tersimpan.'
      )
    ).toBeInTheDocument();
    const confirmBtn = screen.getByRole('button', { name: /Nonaktifkan Rekening/i });
    expect(confirmBtn.className).toMatch(/rose|danger/);
  });

  it('shows balance helper text in edit mode', () => {
    const mockAccount: Account = {
      id: 'acc-edit-1',
      name: 'BCA Prioritas',
      account_type: 'BANK',
      current_balance: 15000000,
      is_active: true,
    };

    render(
      <AccountModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} accountToEdit={mockAccount} />
    );

    expect(
      screen.getByText(
        'Saldo dihitung dari transaksi. Gunakan Sesuaikan Saldo bila berbeda dengan saldo asli.'
      )
    ).toBeInTheDocument();
  });

  it('adjusts asset balance: preview direction, endpoint call, toast and refresh', async () => {
    const adjustSpy = vi.spyOn(apiClient, 'adjustAccountBalance').mockResolvedValue({
      id: 'acc-edit-1',
      name: 'BCA Prioritas',
      account_type: 'BANK',
      current_balance: 15100000,
      is_active: true,
    });
    const handleSuccess = vi.fn().mockResolvedValue(undefined);
    const handleClose = vi.fn();
    const mockAccount: Account = {
      id: 'acc-edit-1',
      name: 'BCA Prioritas',
      account_type: 'BANK',
      current_balance: 15000000,
      is_active: true,
    };

    render(
      <ToastProvider>
        <AccountModal
          isOpen={true}
          onClose={handleClose}
          onSuccess={handleSuccess}
          accountToEdit={mockAccount}
        />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Sesuaikan Saldo/i }));
    const actualInput = screen.getByLabelText(/Saldo Sebenarnya/i);

    fireEvent.change(actualInput, { target: { value: '14900000' } });
    expect(
      screen.getByText('Akan dicatat pengeluaran Rp 100.000 sebagai Penyesuaian Saldo')
    ).toBeInTheDocument();

    fireEvent.change(actualInput, { target: { value: '15100000' } });
    expect(
      screen.getByText('Akan dicatat pemasukan Rp 100.000 sebagai Penyesuaian Saldo')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Simpan Penyesuaian/i }));

    await waitFor(() => {
      expect(adjustSpy).toHaveBeenCalledWith('acc-edit-1', { actual_balance: '15100000' });
      expect(handleSuccess).toHaveBeenCalled();
      expect(handleClose).toHaveBeenCalled();
    });
    expect(await screen.findByText('Saldo berhasil disesuaikan.')).toBeInTheDocument();
  });

  it('reverses preview direction for LIABILITY accounts', () => {
    const mockLiabilityAccount: Account = {
      id: 'acc-edit-liability',
      name: 'Kredivo',
      account_type: 'LIABILITY',
      current_balance: 1250000,
      is_active: true,
    };

    render(
      <AccountModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        accountToEdit={mockLiabilityAccount}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Sesuaikan Saldo/i }));
    const actualInput = screen.getByLabelText(/Saldo Sebenarnya/i);

    // Saldo utang naik = pengeluaran.
    fireEvent.change(actualInput, { target: { value: '1350000' } });
    expect(
      screen.getByText('Akan dicatat pengeluaran Rp 100.000 sebagai Penyesuaian Saldo')
    ).toBeInTheDocument();

    // Saldo utang turun = pemasukan.
    fireEvent.change(actualInput, { target: { value: '1150000' } });
    expect(
      screen.getByText('Akan dicatat pemasukan Rp 100.000 sebagai Penyesuaian Saldo')
    ).toBeInTheDocument();
  });

  it('shows adjust-balance error and does not refresh on failure', async () => {
    vi.spyOn(apiClient, 'adjustAccountBalance').mockRejectedValue(
      new Error('Rekening nonaktif tidak dapat disesuaikan saldonya.')
    );
    const handleSuccess = vi.fn();
    const handleClose = vi.fn();
    const mockAccount: Account = {
      id: 'acc-edit-1',
      name: 'BCA Prioritas',
      account_type: 'BANK',
      current_balance: 15000000,
      is_active: true,
    };

    render(
      <AccountModal
        isOpen={true}
        onClose={handleClose}
        onSuccess={handleSuccess}
        accountToEdit={mockAccount}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Sesuaikan Saldo/i }));
    fireEvent.change(screen.getByLabelText(/Saldo Sebenarnya/i), {
      target: { value: '15100000' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Simpan Penyesuaian/i }));

    await waitFor(() => {
      expect(
        screen.getByText('Rekening nonaktif tidak dapat disesuaikan saldonya.')
      ).toBeInTheDocument();
    });
    expect(handleSuccess).not.toHaveBeenCalled();
    expect(handleClose).not.toHaveBeenCalled();
  });

  it('adjust-balance: negative actual balance allowed with correct preview and submit', async () => {
    const adjustSpy = vi.spyOn(apiClient, 'adjustAccountBalance').mockResolvedValue({
      id: 'acc-edit-1', name: 'BCA Prioritas', account_type: 'BANK', current_balance: -100000, is_active: true,
    } as any);
    const handleSuccess = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <AccountModal isOpen={true} onClose={vi.fn()} onSuccess={handleSuccess}
          accountToEdit={{ id: 'acc-edit-1', name: 'BCA Prioritas', account_type: 'BANK', current_balance: 15000000, is_active: true }} />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Sesuaikan Saldo/i }));
    fireEvent.change(screen.getByLabelText(/Saldo Sebenarnya/i), { target: { value: '-100000' } });
    expect(screen.queryByText(/tidak boleh bernilai negatif/i)).not.toBeInTheDocument();
    expect(screen.getByText('Akan dicatat pengeluaran Rp 15.100.000 sebagai Penyesuaian Saldo')).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: /Simpan Penyesuaian/i });
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);
    await waitFor(() => {
      expect(adjustSpy).toHaveBeenCalledWith('acc-edit-1', { actual_balance: '-100000' });
      expect(handleSuccess).toHaveBeenCalled();
    });
  });

  it('adjust-balance: sub-cent and giant actual balance blocked in UI', () => {
    render(
      <AccountModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()}
        accountToEdit={{ id: 'acc-edit-1', name: 'BCA Prioritas', account_type: 'BANK', current_balance: 15000000, is_active: true }} />
    );
    fireEvent.click(screen.getByRole('button', { name: /Sesuaikan Saldo/i }));
    const input = screen.getByLabelText(/Saldo Sebenarnya/i);
    fireEvent.change(input, { target: { value: '1000000.001' } });
    expect(screen.getByText(/maksimal 2 angka desimal/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simpan Penyesuaian/i })).toBeDisabled();
    fireEvent.change(input, { target: { value: '10000000000000' } });
    expect(screen.getByText(/terlalu besar/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simpan Penyesuaian/i })).toBeDisabled();
    fireEvent.change(input, { target: { value: '-10000000000000' } });
    expect(screen.getByText(/terlalu besar/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Simpan Penyesuaian/i })).toBeDisabled();
  });
});
