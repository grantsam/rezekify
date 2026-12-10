import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProfileModal } from '../components/ProfileModal';
import { ToastProvider } from '../context/ToastContext';
import type { User } from '../types/api';

describe('ProfileModal', () => {
  const baseUser: User = {
    id: 'usr-1',
    email: 'budi@rezekify.id',
    full_name: 'Budi Santoso',
    telegram_chat_id: 987654321,
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const renderModal = (props: Partial<React.ComponentProps<typeof ProfileModal>> = {}) =>
    render(
      <ToastProvider>
        <ProfileModal
          isOpen={true}
          onClose={vi.fn()}
          user={baseUser}
          onUpdateProfile={vi.fn().mockResolvedValue(undefined)}
          onOpenSettings={vi.fn()}
          {...props}
        />
      </ToastProvider>
    );

  it('associates every form label with its input via htmlFor/id and shows read-only Telegram status', () => {
    renderModal();

    const nameInput = screen.getByLabelText(/Nama Lengkap/i);
    expect(nameInput).toHaveAttribute('id', 'profile-full-name');
    expect(nameInput).toHaveValue('Budi Santoso');

    const emailInput = screen.getByLabelText(/Alamat Email/i);
    expect(emailInput).toHaveAttribute('id', 'profile-email');
    expect(emailInput).toBeDisabled();
    expect(emailInput).toHaveValue('budi@rezekify.id');

    expect(screen.getByText('Terhubung')).toBeInTheDocument();
    expect(screen.getByText('987654321')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/123456789/i)).not.toBeInTheDocument();
  });

  it('renders unlinked Telegram status and invokes onOpenSettings when clicking Kelola di Pengaturan', () => {
    const onOpenSettings = vi.fn();
    renderModal({
      user: { ...baseUser, telegram_chat_id: null },
      onOpenSettings,
    });

    expect(screen.getByText('Telegram Belum Terhubung')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Kelola di Pengaturan' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('resets unsaved edits and error state when reopened', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <ToastProvider>
        <ProfileModal
          isOpen={true}
          onClose={onClose}
          user={baseUser}
          onUpdateProfile={vi.fn()}
        />
      </ToastProvider>
    );

    const nameInput = screen.getByLabelText(/Nama Lengkap/i);
    fireEvent.change(nameInput, { target: { value: 'A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan Perubahan' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/antara 2 dan 100 karakter/i);

    rerender(
      <ToastProvider>
        <ProfileModal
          isOpen={false}
          onClose={onClose}
          user={baseUser}
          onUpdateProfile={vi.fn()}
        />
      </ToastProvider>
    );

    rerender(
      <ToastProvider>
        <ProfileModal
          isOpen={true}
          onClose={onClose}
          user={baseUser}
          onUpdateProfile={vi.fn()}
        />
      </ToastProvider>
    );

    expect(screen.getByLabelText(/Nama Lengkap/i)).toHaveValue('Budi Santoso');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('submits trimmed full_name to onUpdateProfile, shows toast, and closes modal', async () => {
    const onClose = vi.fn();
    const onUpdateProfile = vi.fn().mockResolvedValue(undefined);
    renderModal({ onClose, onUpdateProfile });

    fireEvent.change(screen.getByLabelText(/Nama Lengkap/i), {
      target: { value: '  Siti Aminah  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan Perubahan' }));

    await waitFor(() => {
      expect(onUpdateProfile).toHaveBeenCalledWith({ full_name: 'Siti Aminah' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText('Profil Anda berhasil diperbarui.')).toBeInTheDocument();
  });

  it('displays error alert and stays open when onUpdateProfile rejects', async () => {
    const onClose = vi.fn();
    const onUpdateProfile = vi.fn().mockRejectedValue(new Error('Gagal memperbarui nama di server.'));
    renderModal({ onClose, onUpdateProfile });

    fireEvent.change(screen.getByLabelText(/Nama Lengkap/i), {
      target: { value: 'Siti Aminah' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan Perubahan' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Gagal memperbarui nama di server.');
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
