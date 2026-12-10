import React, { useEffect, useState } from 'react';
import { Button } from '@heroui/react';
import { AlertCircle, CheckCircle2, Loader2, PauseCircle, ShieldAlert } from 'lucide-react';
import { updatePlatformConfig } from '../../services/adminApi';
import type { GuardrailMode, PlatformAIConfigResponse } from '../../types/api';
import { normalizeApiError } from '../../utils/errorMessages';

export interface QuotaAndRateLimitTabProps {
  config: PlatformAIConfigResponse | null;
  onConfigUpdated: (updated: PlatformAIConfigResponse) => void;
}

interface ConfigFormState {
  is_shared_ai_paused: boolean;
  user_daily_shared_quota: string;
  global_daily_shared_cap: string;
  burst_chat_per_minute: string;
  burst_media_per_minute: string;
  burst_byok_per_minute: string;
  guardrail_mode: GuardrailMode;
}

function toFormState(cfg: PlatformAIConfigResponse | null): ConfigFormState {
  return {
    is_shared_ai_paused: cfg?.is_shared_ai_paused ?? false,
    user_daily_shared_quota: String(cfg?.user_daily_shared_quota ?? 30),
    global_daily_shared_cap: String(cfg?.global_daily_shared_cap ?? 2000),
    burst_chat_per_minute: String(cfg?.burst_chat_per_minute ?? 10),
    burst_media_per_minute: String(cfg?.burst_media_per_minute ?? 3),
    burst_byok_per_minute: String(cfg?.burst_byok_per_minute ?? 20),
    guardrail_mode: cfg?.guardrail_mode ?? 'STRICT_FINANCE',
  };
}

export const QuotaAndRateLimitTab: React.FC<QuotaAndRateLimitTabProps> = ({
  config,
  onConfigUpdated,
}) => {
  const [form, setForm] = useState<ConfigFormState>(() => toFormState(config));
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ isError: boolean; text: string } | null>(null);

  useEffect(() => {
    setForm(toFormState(config));
  }, [config]);

  const parsePositiveInt = (raw: string, min: number, max: number, label: string): number | string => {
    const num = Number(raw);
    if (!raw.trim() || !Number.isInteger(num) || num < min || num > max) {
      return `${label} harus berupa bilangan bulat antara ${min} dan ${max.toLocaleString('id-ID')}.`;
    }
    return num;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const userQuota = parsePositiveInt(form.user_daily_shared_quota, 1, 100000, 'Kuota Harian Per Pengguna');
    if (typeof userQuota === 'string') return setFeedback({ isError: true, text: userQuota });

    const globalCap = parsePositiveInt(form.global_daily_shared_cap, 0, 10000000, 'Batas Total Harian Global');
    if (typeof globalCap === 'string') return setFeedback({ isError: true, text: globalCap });

    const burstChat = parsePositiveInt(form.burst_chat_per_minute, 1, 1000, 'Batas Burst Chat');
    if (typeof burstChat === 'string') return setFeedback({ isError: true, text: burstChat });

    const burstMedia = parsePositiveInt(form.burst_media_per_minute, 1, 1000, 'Batas Burst Media');
    if (typeof burstMedia === 'string') return setFeedback({ isError: true, text: burstMedia });

    const burstByok = parsePositiveInt(form.burst_byok_per_minute, 1, 1000, 'Batas Burst BYOK');
    if (typeof burstByok === 'string') return setFeedback({ isError: true, text: burstByok });

    try {
      setIsSaving(true);
      setFeedback(null);
      const updated = await updatePlatformConfig({
        is_shared_ai_paused: form.is_shared_ai_paused,
        user_daily_shared_quota: userQuota,
        global_daily_shared_cap: globalCap,
        burst_chat_per_minute: burstChat,
        burst_media_per_minute: burstMedia,
        burst_byok_per_minute: burstByok,
        guardrail_mode: form.guardrail_mode,
      });
      onConfigUpdated(updated);
      setFeedback({ isError: false, text: 'Konfigurasi platform berhasil disimpan.' });
    } catch (err) {
      setFeedback({
        isError: true,
        text: normalizeApiError(
          err,
          'Konfigurasi kuota gagal disimpan karena kendala sementara. Coba lagi.'
        ),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
      {feedback && (
        <div
          role={feedback.isError ? 'alert' : 'status'}
          className={`p-3.5 rounded-2xl border text-xs font-semibold flex items-center gap-2 ${
            feedback.isError
              ? 'bg-rose-50 dark:bg-rose-500/15 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
              : 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          {feedback.isError ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Emergency Pause Card */}
      <div
        className={`rounded-[28px] border p-5 sm:p-6 transition-colors ${
          form.is_shared_ai_paused
            ? 'bg-rose-50/90 dark:bg-rose-950/30 border-rose-300 dark:border-rose-500/40'
            : 'bg-white/80 dark:bg-[#141417] border-slate-200/80 dark:border-zinc-800/80'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <PauseCircle
                className={`w-5 h-5 ${
                  form.is_shared_ai_paused ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'
                }`}
              />
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
                Sakelar Darurat Shared AI
              </h2>
              <span
                className={`text-[11px] font-extrabold px-2.5 py-0.5 rounded-lg border ${
                  form.is_shared_ai_paused
                    ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                }`}
              >
                {form.is_shared_ai_paused ? 'Dijeda Sementara' : 'Aktif Berjalan'}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed max-w-2xl">
              Aktifkan jeda sementara apabila terjadi lonjakan trafik atau kendala upstream. Saat dijeda, pengguna yang memakai Kunci API Pribadi tetap dapat menggunakan Asisten AI Anda tanpa gangguan.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={form.is_shared_ai_paused}
            aria-label="Jeda Shared AI Sementara"
            onClick={() =>
              setForm((prev) => ({ ...prev, is_shared_ai_paused: !prev.is_shared_ai_paused }))
            }
            className={`min-h-[42px] px-4 py-2 rounded-2xl text-xs font-extrabold border shrink-0 transition-colors ${
              form.is_shared_ai_paused
                ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-600 shadow-sm'
                : 'bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-slate-800 dark:text-zinc-200 border-slate-300 dark:border-zinc-700'
            }`}
          >
            {form.is_shared_ai_paused ? 'Lanjutkan Shared AI' : 'Jeda Shared AI Sementara'}
          </button>
        </div>
      </div>

      {/* Quotas & Burst Rate Limits */}
      <div className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
            Batas Kuota Harian &amp; Laju Permintaan
          </h2>
          <p className="text-xs text-slate-600 dark:text-zinc-400 mt-0.5">
            Atur jatah harian WIB (reset pukul 00.00 WIB) dan pembatasan laju per menit yang dapat Anda sesuaikan kapan saja.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="cfg-user-daily-quota"
              className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5"
            >
              Kuota Harian Per Pengguna
            </label>
            <input
              id="cfg-user-daily-quota"
              type="number"
              min={1}
              max={100000}
              value={form.user_daily_shared_quota}
              onChange={(e) => setForm((prev) => ({ ...prev, user_daily_shared_quota: e.target.value }))}
              className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-2xl px-4 py-2.5 text-xs text-slate-900 dark:text-zinc-100 font-mono font-bold min-h-[40px] outline-none"
            />
            <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1">
              Jumlah maksimal permintaan Asisten AI Shared Platform per pengguna per hari (bawaan: 30).
            </p>
          </div>

          <div>
            <label
              htmlFor="cfg-global-daily-cap"
              className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5"
            >
              Batas Total Harian Global
            </label>
            <input
              id="cfg-global-daily-cap"
              type="number"
              min={0}
              max={10000000}
              value={form.global_daily_shared_cap}
              onChange={(e) => setForm((prev) => ({ ...prev, global_daily_shared_cap: e.target.value }))}
              className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-2xl px-4 py-2.5 text-xs text-slate-900 dark:text-zinc-100 font-mono font-bold min-h-[40px] outline-none"
            />
            <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1">
              Total permintaan Shared AI seluruh pengguna per hari. Isi 0 untuk tanpa batas global (0 = Tanpa batas global).
            </p>
          </div>

          <div>
            <label
              htmlFor="cfg-burst-chat"
              className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5"
            >
              Burst Chat per Menit
            </label>
            <input
              id="cfg-burst-chat"
              type="number"
              min={1}
              max={1000}
              value={form.burst_chat_per_minute}
              onChange={(e) => setForm((prev) => ({ ...prev, burst_chat_per_minute: e.target.value }))}
              className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-2xl px-4 py-2.5 text-xs text-slate-900 dark:text-zinc-100 font-mono font-bold min-h-[40px] outline-none"
            />
            <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1">
              Maksimal pesan teks AI per menit untuk setiap pengguna Shared Platform.
            </p>
          </div>

          <div>
            <label
              htmlFor="cfg-burst-media"
              className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5"
            >
              Burst Media (Foto &amp; Suara) per Menit
            </label>
            <input
              id="cfg-burst-media"
              type="number"
              min={1}
              max={1000}
              value={form.burst_media_per_minute}
              onChange={(e) => setForm((prev) => ({ ...prev, burst_media_per_minute: e.target.value }))}
              className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-2xl px-4 py-2.5 text-xs text-slate-900 dark:text-zinc-100 font-mono font-bold min-h-[40px] outline-none"
            />
            <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1">
              Maksimal unggah struk gambar atau pesan suara per menit untuk melindungi biaya multimodal Anda.
            </p>
          </div>

          <div>
            <label
              htmlFor="cfg-burst-byok"
              className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5"
            >
              Burst Kunci Pribadi (BYOK) per Menit
            </label>
            <input
              id="cfg-burst-byok"
              type="number"
              min={1}
              max={1000}
              value={form.burst_byok_per_minute}
              onChange={(e) => setForm((prev) => ({ ...prev, burst_byok_per_minute: e.target.value }))}
              className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-2xl px-4 py-2.5 text-xs text-slate-900 dark:text-zinc-100 font-mono font-bold min-h-[40px] outline-none"
            />
            <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1">
              Batas laju anti-spam bagi pengguna Kunci API Pribadi (tanpa kuota harian platform).
            </p>
          </div>

          <div>
            <label
              htmlFor="cfg-guardrail-mode"
              className="block text-xs font-extrabold text-slate-700 dark:text-zinc-300 mb-1.5"
            >
              Mode Guardrail Asisten AI
            </label>
            <div className="relative">
              <select
                id="cfg-guardrail-mode"
                value={form.guardrail_mode}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, guardrail_mode: e.target.value as GuardrailMode }))
                }
                className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-2xl px-4 py-2.5 text-xs text-slate-900 dark:text-zinc-100 font-bold min-h-[40px] outline-none"
              >
                <option value="STRICT_FINANCE">Ketat Keuangan (STRICT_FINANCE)</option>
                <option value="APP_ONLY">Konteks Aplikasi (APP_ONLY)</option>
              </select>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-zinc-400 mt-1 flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>Menjaga Asisten AI tetap fokus pada keuangan pribadi Anda dan menolak topik di luar konteks.</span>
            </p>
          </div>
        </div>

        <div className="pt-2 flex justify-end">
          <Button
            type="submit"
            isDisabled={isSaving}
            className="min-h-[40px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-sm"
          >
            {isSaving ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="w-4 h-4 animate-spin" /> Menyimpan...
              </span>
            ) : (
              'Simpan Konfigurasi'
            )}
          </Button>
        </div>
      </div>
    </form>
  );
};
