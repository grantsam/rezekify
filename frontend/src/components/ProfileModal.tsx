import React, { useState, useEffect } from 'react';
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button } from '@heroui/react';
import { User as UserIcon, Mail, Send, ShieldCheck, AlertCircle } from 'lucide-react';
import { User } from '../types/api';
import { useToast } from '../context/ToastContext';
import { APP_MODAL_PROPS, mergeModalClassNames } from '../utils/modal';
import { normalizeApiError } from '../utils/errorMessages';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  onUpdateProfile?: (updatedData: Partial<User>) => Promise<void>;
  onOpenSettings?: () => void;
}

export const ProfileModal: React.FC<ProfileModalProps> = ({
  isOpen,
  onClose,
  user,
  onUpdateProfile,
  onOpenSettings,
}) => {
  const { showToast } = useToast();
  const [fullName, setFullName] = useState(user?.full_name || '');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setFullName(user?.full_name || '');
    setErrorMsg(null);
  }, [user, isOpen]);

  const handleSave = async () => {
    if (!onUpdateProfile) return;
    const trimmedName = fullName.trim();
    if (trimmedName.length < 2 || trimmedName.length > 100) {
      setErrorMsg(
        'Nama lengkap belum dapat disimpan. Panjang nama harus antara 2 dan 100 karakter. Periksa kembali nama Anda lalu coba lagi.'
      );
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    try {
      await onUpdateProfile({ full_name: trimmedName });
      showToast({ type: 'success', message: 'Profil Anda berhasil diperbarui.' });
      onClose();
    } catch (err: unknown) {
      setErrorMsg(
        normalizeApiError(
          err,
          'Gagal menyimpan perubahan profil. Terjadi kendala saat memperbarui data Anda. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsLoading(false);
    }
  };

  const isTelegramConnected = user?.telegram_chat_id != null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      {...APP_MODAL_PROPS}
      classNames={mergeModalClassNames({
        base: 'bg-white/95 dark:bg-[#141417] backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-2xl text-slate-900 dark:text-white max-w-md select-none',
        header: 'border-b border-slate-200/80 dark:border-zinc-800/80 pb-4',
        footer: 'border-t border-slate-200/80 dark:border-zinc-800/80 pt-4',
      })}
    >
      <ModalContent>
        <ModalHeader className="flex items-center gap-3 text-left">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-[#0F766E] to-[#10B981] text-white flex items-center justify-center font-extrabold shadow-md shadow-emerald-900/20 shrink-0">
            <UserIcon className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">Profil Pengguna</h3>
            <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
              Kelola data akun dan integrasi Rezekify Anda
            </p>
          </div>
        </ModalHeader>

        <ModalBody className="py-6 space-y-4 text-left">
          {errorMsg && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300 font-medium"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Field: Nama Lengkap */}
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="profile-full-name"
              className="text-xs font-bold text-slate-700 dark:text-zinc-300"
            >
              Nama Lengkap
            </label>
            <div className="relative flex items-center">
              <UserIcon className="w-4 h-4 text-slate-600 dark:text-zinc-400 absolute left-3.5 pointer-events-none" />
              <input
                id="profile-full-name"
                type="text"
                placeholder="Masukkan nama lengkap Anda"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full pl-10 pr-3.5 py-2.5 bg-slate-50 dark:bg-[#0c0c0e] border border-slate-200 dark:border-zinc-800 rounded-xl text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-600 dark:placeholder:text-zinc-400 focus:outline-none focus:border-zinc-600 focus:ring-1 focus:ring-zinc-600 transition-all"
              />
            </div>
          </div>

          {/* Field: Alamat Email (Read-only) */}
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="profile-email"
              className="text-xs font-bold text-slate-700 dark:text-zinc-300"
            >
              Alamat Email
            </label>
            <div className="relative flex items-center">
              <Mail className="w-4 h-4 text-slate-600 dark:text-zinc-400 absolute left-3.5 pointer-events-none" />
              <input
                id="profile-email"
                type="email"
                disabled
                value={user?.email || ''}
                className="w-full pl-10 pr-3.5 py-2.5 bg-slate-100 dark:bg-zinc-900/40 border border-slate-200 dark:border-zinc-800/80 rounded-xl text-xs font-medium text-slate-600 dark:text-zinc-400 cursor-not-allowed"
              />
            </div>
          </div>

          {/* Status Telegram (Read-only) */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-900/50 border border-slate-200 dark:border-zinc-800/80 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Send className="w-4 h-4 text-teal-700 dark:text-emerald-400 shrink-0" />
                <span className="text-xs font-bold text-slate-800 dark:text-zinc-200">
                  Integrasi Telegram
                </span>
              </div>
              <span
                className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full shrink-0 ${
                  isTelegramConnected
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                    : 'bg-slate-200/80 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300'
                }`}
              >
                {isTelegramConnected ? 'Terhubung' : 'Telegram Belum Terhubung'}
              </span>
            </div>

            {isTelegramConnected ? (
              <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                ID Telegram Anda: <span className="font-mono font-semibold">{user?.telegram_chat_id}</span>
              </p>
            ) : (
              <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                Tautkan akun Telegram Anda untuk mencatat transaksi lewat chat dan menerima pengingat tagihan H-7.
              </p>
            )}

            {onOpenSettings && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="text-xs font-bold text-teal-700 dark:text-emerald-400 hover:underline min-h-[38px] inline-flex items-center cursor-pointer"
                >
                  Kelola di Pengaturan
                </button>
              </div>
            )}
          </div>

          {/* Status Autentikasi Box */}
          <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center gap-2.5 mt-2">
            <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <div>
              <p className="text-xs font-extrabold text-slate-800 dark:text-white">Status Autentikasi</p>
              <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                Sesi akun Anda aktif dan terlindungi enkripsi.
              </p>
            </div>
          </div>
        </ModalBody>

        <ModalFooter>
          <Button variant="flat" onPress={onClose} className="rounded-xl font-bold text-xs">
            Batal
          </Button>
          <Button
            isLoading={isLoading}
            onPress={handleSave}
            className="bg-gradient-to-r from-[#0F766E] to-[#10B981] text-white font-extrabold text-xs rounded-xl shadow-md shadow-emerald-900/20 px-5"
          >
            Simpan Perubahan
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
