import React, { useEffect, useState } from 'react';
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from '@heroui/react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { createSharedProvider, updateSharedProvider } from '../../services/adminApi';
import type { SharedAIProtocol, SharedProviderResponse } from '../../types/api';
import { APP_MODAL_PROPS, mergeModalClassNames } from '../../utils/modal';
import { normalizeApiError } from '../../utils/errorMessages';

export interface ProviderModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (provider: SharedProviderResponse) => void;
  provider?: SharedProviderResponse | null;
}

const PROTOCOLS: SharedAIProtocol[] = ['OPENAI', 'ANTHROPIC', 'GEMINI'];

export const ProviderModal: React.FC<ProviderModalProps> = ({
  isOpen,
  onClose,
  onSaved,
  provider = null,
}) => {
  const isEditing = Boolean(provider);
  const [name, setName] = useState('');
  const [protocol, setProtocol] = useState<SharedAIProtocol>('GEMINI');
  const [baseUrl, setBaseUrl] = useState('');
  const [priorityInput, setPriorityInput] = useState('100');
  const [isEnabled, setIsEnabled] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(provider?.name || '');
    setProtocol(provider?.protocol || 'GEMINI');
    setBaseUrl(provider?.base_url || '');
    setPriorityInput(String(provider?.priority ?? 100));
    setIsEnabled(provider?.is_enabled ?? true);
    setErrorMsg(null);
  }, [isOpen, provider]);

  const validateAndBuildPayload = () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      return { error: 'Nama provider wajib diisi.' };
    }
    const trimmedUrl = baseUrl.trim();
    if (protocol !== 'GEMINI' && !trimmedUrl) {
      return { error: 'Alamat URL dasar wajib diisi untuk protokol OpenAI atau Anthropic.' };
    }
    if (trimmedUrl && !trimmedUrl.startsWith('https://')) {
      return { error: 'Alamat URL dasar harus diawali dengan https://.' };
    }
    const parsedPriority = Number(priorityInput);
    if (!Number.isInteger(parsedPriority) || parsedPriority < 1 || parsedPriority > 10000) {
      return { error: 'Prioritas harus berupa bilangan bulat antara 1 dan 10.000.' };
    }
    return {
      payload: {
        name: trimmedName,
        protocol,
        base_url: trimmedUrl || null,
        priority: parsedPriority,
        is_enabled: isEnabled,
      },
    };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateAndBuildPayload();
    if (check.error || !check.payload) {
      setErrorMsg(check.error || 'Data provider belum lengkap.');
      return;
    }

    try {
      setIsSubmitting(true);
      setErrorMsg(null);
      const saved =
        isEditing && provider
          ? await updateSharedProvider(provider.id, check.payload)
          : await createSharedProvider(check.payload);
      onSaved(saved);
      onClose();
    } catch (err) {
      setErrorMsg(
        normalizeApiError(
          err,
          'Provider gagal disimpan karena kendala sementara. Periksa isian Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      {...APP_MODAL_PROPS}
      classNames={mergeModalClassNames({
        base: 'bg-white dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 text-slate-900 dark:text-zinc-100 max-w-lg rounded-[28px] shadow-2xl',
      })}
    >
      <ModalContent>
        {() => (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col flex-1 min-h-0 overflow-hidden">
            <ModalHeader>
              <div>
                <h3 className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-white">
                  {isEditing ? 'Ubah Provider Shared AI' : 'Tambah Provider Shared AI'}
                </h3>
                <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium mt-0.5">
                  Atur protokol layanan, prioritas rotasi, dan status aktif provider.
                </p>
              </div>
            </ModalHeader>

            <ModalBody className="space-y-4 pb-6">
              {errorMsg && (
                <div
                  role="alert"
                  className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="provider-name-input"
                  className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5"
                >
                  Nama Provider
                </label>
                <input
                  id="provider-name-input"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Contoh: Gemini Utama atau Groq Cadangan"
                  className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-2xl px-4 py-2.5 text-xs text-slate-900 dark:text-zinc-100 outline-none font-medium min-h-[40px]"
                />
              </div>

              <div>
                <span className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5">
                  Protokol Layanan
                </span>
                <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Protokol Layanan Provider">
                  {PROTOCOLS.map((item) => {
                    const selected = protocol === item;
                    return (
                      <button
                        key={item}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setProtocol(item)}
                        className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-extrabold border transition-colors ${
                          selected
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                            : 'bg-slate-50 dark:bg-zinc-900 text-slate-700 dark:text-zinc-300 border-slate-200 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800'
                        }`}
                      >
                        {item}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label
                  htmlFor="provider-base-url-input"
                  className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5"
                >
                  Alamat URL Dasar (Base URL)
                </label>
                <input
                  id="provider-base-url-input"
                  type="url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={
                    protocol === 'ANTHROPIC'
                      ? 'https://api.anthropic.com'
                      : protocol === 'OPENAI'
                        ? 'https://api.openai.com/v1'
                        : 'Opsional untuk Gemini bawaan Google'
                  }
                  className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-2xl px-4 py-2.5 text-xs text-slate-900 dark:text-zinc-100 outline-none font-medium min-h-[40px]"
                />
                <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium mt-1">
                  Wajib diisi (https://...) untuk protokol OpenAI atau Anthropic; opsional untuk Gemini.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                <div>
                  <label
                    htmlFor="provider-priority-input"
                    className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5"
                  >
                    Prioritas Rotasi
                  </label>
                  <input
                    id="provider-priority-input"
                    type="number"
                    min={1}
                    max={10000}
                    value={priorityInput}
                    onChange={(e) => setPriorityInput(e.target.value)}
                    className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-2xl px-4 py-2.5 text-xs text-slate-900 dark:text-zinc-100 outline-none font-mono font-bold min-h-[40px]"
                  />
                  <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium mt-1">
                    Angka lebih kecil diprioritaskan lebih dahulu.
                  </p>
                </div>

                <div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isEnabled}
                    onClick={() => setIsEnabled((prev) => !prev)}
                    className={`w-full min-h-[40px] px-4 py-2 rounded-2xl border text-xs font-extrabold flex items-center justify-between transition-colors ${
                      isEnabled
                        ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-100 dark:bg-zinc-900 border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-300'
                    }`}
                  >
                    <span>Status Provider</span>
                    <span>{isEnabled ? 'Aktif' : 'Nonaktif'}</span>
                  </button>
                </div>
              </div>
            </ModalBody>

            <ModalFooter className="border-t border-slate-200/80 dark:border-zinc-800/80">
              <Button
                type="button"
                variant="light"
                onPress={onClose}
                className="min-h-[38px] rounded-xl text-xs font-bold text-slate-600 dark:text-zinc-300"
              >
                Batal
              </Button>
              <Button
                type="submit"
                isDisabled={isSubmitting}
                className="min-h-[38px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-sm"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Simpan Provider'}
              </Button>
            </ModalFooter>
          </form>
        )}
      </ModalContent>
    </Modal>
  );
};
