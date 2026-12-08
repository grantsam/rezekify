import React, { useState, useEffect, useCallback } from 'react';
import { LayoutGroup, motion, AnimatePresence } from 'framer-motion';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  Button,
} from '@heroui/react';
import {
  Bot,
  Send,
  ExternalLink,
  Eye,
  EyeOff,
  Copy,
  Check,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Radio,
  Server,
  Calendar,
  Plus,
  Trash2,
  KeyRound,
  X,
} from 'lucide-react';
import {
  getSettings,
  validateAIKey,
  updateAISettings,
  unlinkTelegram,
  getTelegramPairingCode,
  updateUserProfile,
} from '../services/apiClient';
import {
  SettingsResponse,
  AISettingsResponse,
  AIProtocolType,
  BYOKProfileInput,
} from '../types/api';
import { MODAL_MOTION_PROPS, PILL_SPRING, TAUT_EASE, useHasBeenOpened } from '../utils/motion';

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSettingsUpdated?: () => void;
}

interface DraftBYOKKey {
  id: string;
  label: string;
  key_hint: string;
  api_key?: string;
  is_saved: boolean;
}

interface DraftBYOKProfile {
  id: string;
  name: string;
  protocol: AIProtocolType;
  base_url: string;
  models: string[];
  active_key_id: string | null;
  keys: DraftBYOKKey[];
}

function generateLocalId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function maskDraftKeyHint(rawKey: string): string {
  const trimmed = rawKey.trim();
  return trimmed.length >= 4 ? `...${trimmed.slice(-4)}` : '••••';
}

function createEmptyProfile(index: number): DraftBYOKProfile {
  return {
    id: generateLocalId('prof'),
    name: index === 1 ? 'Profil Utama' : `Profil BYOK ${index}`,
    protocol: 'OPENAI',
    base_url: '',
    models: [],
    active_key_id: null,
    keys: [],
  };
}

function hydrateProfilesFromAI(ai: AISettingsResponse): {
  profiles: DraftBYOKProfile[];
  activeProfileId: string | null;
  activeModel: string;
} {
  if (ai.profiles && ai.profiles.length > 0) {
    const mapped: DraftBYOKProfile[] = ai.profiles.map((p) => {
      const fallbackKeyId = p.keys.find((k) => k.is_active)?.id ?? p.keys[0]?.id ?? null;
      return {
        id: p.id,
        name: p.name,
        protocol: p.protocol,
        base_url: p.base_url,
        models: [...p.models],
        active_key_id: p.active_key_id ?? fallbackKeyId,
        keys: p.keys.map((k) => ({
          id: k.id,
          label: k.label,
          key_hint: k.key_hint,
          is_saved: true,
        })),
      };
    });
    const matchedProfile = mapped.find((p) => p.id === ai.active_profile_id) ?? mapped[0];
    const activeModel =
      ai.is_custom_ai_enabled && ai.model && matchedProfile.models.includes(ai.model)
        ? ai.model
        : matchedProfile.models[0] ?? '';
    return { profiles: mapped, activeProfileId: matchedProfile.id, activeModel };
  }

  if (ai.is_custom_ai_enabled && ai.base_url) {
    const legacyKeyId = 'legacy-key-1';
    const legacyProfile: DraftBYOKProfile = {
      id: 'legacy-default',
      name: 'Profil Utama',
      protocol: ai.protocol ?? 'OPENAI',
      base_url: ai.base_url,
      models: ai.model ? [ai.model] : [],
      active_key_id: ai.has_api_key ? legacyKeyId : null,
      keys: ai.has_api_key
        ? [
            {
              id: legacyKeyId,
              label: 'Kunci Utama',
              key_hint: ai.key_hint || '...',
              is_saved: true,
            },
          ]
        : [],
    };
    return {
      profiles: [legacyProfile],
      activeProfileId: legacyProfile.id,
      activeModel: ai.model ?? '',
    };
  }

  return { profiles: [], activeProfileId: null, activeModel: '' };
}

function mergeDraftInputsIntoProfile(
  profile: DraftBYOKProfile,
  draftModel: string,
  draftKeyLabel: string,
  draftApiKey: string,
  selectedModel: string
): { profile: DraftBYOKProfile; activeModel: string } {
  const trimmedModel = draftModel.trim();
  const nextModels =
    trimmedModel && !profile.models.includes(trimmedModel)
      ? [...profile.models, trimmedModel]
      : [...profile.models];

  const trimmedKey = draftApiKey.trim();
  let nextKeys = [...profile.keys];
  let nextActiveKeyId = profile.active_key_id;

  if (trimmedKey) {
    const newKey: DraftBYOKKey = {
      id: generateLocalId('key'),
      label: draftKeyLabel.trim() || `Key ${nextKeys.length + 1}`,
      key_hint: maskDraftKeyHint(trimmedKey),
      api_key: trimmedKey,
      is_saved: false,
    };
    nextKeys = [...nextKeys, newKey];
    if (!nextActiveKeyId) {
      nextActiveKeyId = newKey.id;
    }
  }

  const activeModel =
    selectedModel && nextModels.includes(selectedModel)
      ? selectedModel
      : trimmedModel || nextModels[0] || '';

  return {
    profile: {
      ...profile,
      models: nextModels,
      keys: nextKeys,
      active_key_id: nextActiveKeyId,
    },
    activeModel,
  };
}

function validateProfilesForSave(profiles: DraftBYOKProfile[]): string | null {
  if (profiles.length === 0) {
    return 'Tambahkan minimal satu profil BYOK sebelum menyimpan.';
  }
  for (const profile of profiles) {
    if (!profile.name.trim()) return 'Nama profil wajib diisi.';
    if (!profile.base_url.trim()) return 'Base URL wajib diisi saat mengaktifkan endpoint custom.';
    if (!profile.base_url.trim().startsWith('https://')) return 'Base URL harus diawali dengan https://';
    if (profile.models.length === 0) return 'Nama model wajib diisi saat mengaktifkan endpoint custom.';
    if (profile.keys.length === 0) return 'Kunci API wajib diisi untuk mengaktifkan AI kustom (BYOK).';
    if (!profile.active_key_id || !profile.keys.some((k) => k.id === profile.active_key_id)) {
      return 'Pilih satu kunci API aktif pada setiap profil BYOK.';
    }
  }
  return null;
}

function toProfileInputs(profiles: DraftBYOKProfile[]): BYOKProfileInput[] {
  return profiles.map((p) => ({
    id: p.id,
    name: p.name.trim(),
    protocol: p.protocol,
    base_url: p.base_url.trim(),
    models: p.models,
    active_key_id: p.active_key_id,
    keys: p.keys.map((k) => ({
      id: k.id,
      label: k.label.trim() || 'API Key',
      ...(k.api_key ? { api_key: k.api_key } : {}),
      is_active: k.id === p.active_key_id,
    })),
  }));
}

interface TelegramTabProps {
  settings: SettingsResponse | null;
  pairingCode: string | null;
  isGeneratingCode: boolean;
  isCopied: boolean;
  isUnlinking: boolean;
  isConfirmingUnlink: boolean;
  onGenerateCode: () => void;
  onCopyCode: () => void;
  onRequestUnlink: () => void;
  onCancelUnlink: () => void;
  onConfirmUnlink: () => void;
}

const TelegramTabContent: React.FC<TelegramTabProps> = ({
  settings,
  pairingCode,
  isGeneratingCode,
  isCopied,
  isUnlinking,
  isConfirmingUnlink,
  onGenerateCode,
  onCopyCode,
  onRequestUnlink,
  onCancelUnlink,
  onConfirmUnlink,
}) => (
  <div className="space-y-4 pt-1">
    <div className="p-4 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800/80 rounded-2xl space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <span className="text-xs font-bold text-zinc-600 dark:text-zinc-400 block mb-1">Status Koneksi</span>
          {settings?.telegram?.is_connected ? (
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
              <span className="text-xs sm:text-sm font-extrabold text-emerald-700 dark:text-emerald-400">
                Terhubung: ID {settings.telegram.telegram_chat_id}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
              <span className="text-xs sm:text-sm font-extrabold text-amber-800 dark:text-amber-400">Belum Terhubung</span>
            </div>
          )}
        </div>
        {settings?.telegram?.is_connected && !isConfirmingUnlink && (
          <Button
            size="sm"
            variant="flat"
            color="danger"
            onPress={onRequestUnlink}
            isDisabled={isUnlinking}
            className="text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-xs font-extrabold rounded-xl min-h-[38px]"
          >
            {isUnlinking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Putuskan Hubungan'}
          </Button>
        )}
      </div>

      {settings?.telegram?.is_connected && isConfirmingUnlink && (
        <div
          role="region"
          aria-label="Konfirmasi putuskan tautan Telegram"
          className="p-3 bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 rounded-xl space-y-2.5 text-xs"
        >
          <p className="font-semibold text-rose-700 dark:text-rose-300">
            Putuskan tautan Telegram? Pencatatan via bot akan berhenti sampai ditautkan ulang.
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="light"
              onPress={onCancelUnlink}
              isDisabled={isUnlinking}
              className="text-zinc-600 dark:text-zinc-300 font-bold rounded-xl text-xs min-h-[34px]"
            >
              Batal
            </Button>
            <Button
              size="sm"
              color="danger"
              onPress={onConfirmUnlink}
              isLoading={isUnlinking}
              isDisabled={isUnlinking}
              className="bg-rose-600 hover:bg-rose-500 text-white font-extrabold rounded-xl text-xs min-h-[34px]"
            >
              Putuskan Telegram
            </Button>
          </div>
        </div>
      )}
    </div>

    {!settings?.telegram?.is_connected ? (
      <div className="p-4 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800/80 rounded-2xl space-y-4">
        <h4 className="text-xs font-extrabold text-zinc-800 dark:text-zinc-200">Langkah Menghubungkan:</h4>
        <ol className="text-xs text-zinc-700 dark:text-zinc-300 font-medium space-y-2 list-decimal list-inside">
          <li>Klik tombol <strong>Dapatkan Kode Pairing</strong> di bawah.</li>
          <li>Klik tombol tautan instan 1-klik untuk membuka bot Telegram.</li>
          <li>Tekan <strong>START</strong> di Telegram dan akun Anda langsung terhubung!</li>
        </ol>

        {!pairingCode ? (
          <Button
            size="sm"
            onPress={onGenerateCode}
            isDisabled={isGeneratingCode}
            className="w-full bg-teal-600 hover:bg-teal-500 text-white font-extrabold rounded-xl min-h-[40px] shadow-md shadow-teal-950/20 focus-visible:ring-2 focus-visible:ring-teal-500/70"
          >
            {isGeneratingCode ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Dapatkan Kode Pairing Baru'}
          </Button>
        ) : (
          <div className="p-4 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-2xl space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs text-emerald-700 dark:text-emerald-400 font-bold">Kode Pairing Anda:</span>
              <span className="text-[11px] text-zinc-600 dark:text-zinc-400 font-medium">Berlaku 15 menit</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-2xl font-mono font-extrabold text-zinc-900 dark:text-white tracking-wider bg-white dark:bg-[#0c0c0e] px-4 py-2 rounded-xl border border-zinc-200 dark:border-zinc-800 grow text-center">
                {pairingCode}
              </span>
              <Button
                size="sm"
                variant="flat"
                onPress={onCopyCode}
                aria-label="Salin kode pairing"
                className="bg-zinc-200 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-300 dark:border-zinc-700 rounded-xl min-h-[44px] min-w-[44px]"
              >
                {isCopied ? <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-4 h-4" />}
              </Button>
            </div>
            <a
              href={`https://t.me/${settings?.telegram?.bot_username || 'RezekifyBot'}?start=${pairingCode}`}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-2.5 px-4 bg-teal-600 hover:bg-teal-500 text-white text-xs font-extrabold rounded-xl flex items-center justify-center gap-2 transition-all shadow-md shadow-teal-950/20 min-h-[40px]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Buka Telegram Sekarang (1-Klik)
            </a>
          </div>
        )}
      </div>
    ) : (
      <div className="p-4 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800/80 rounded-2xl space-y-2 text-xs text-zinc-700 dark:text-zinc-300 font-medium">
        <p className="flex items-center gap-1.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 inline shrink-0" />
          Bot Telegram aktif dan siap menerima pesan.
        </p>
        <p>Anda dapat mencatat pengeluaran langsung via teks santai, foto struk belanja, atau pesan suara.</p>
      </div>
    )}
  </div>
);

interface BYOKModelsSectionProps {
  models: string[];
  selectedModel: string;
  draftModel: string;
  protocol: AIProtocolType;
  onDraftModelChange: (val: string) => void;
  onSelectModel: (modelName: string) => void;
  onAddModel: () => void;
  onRemoveModel: (modelName: string) => void;
}

const MODEL_CHIP_VARIANTS = {
  initial: { opacity: 0, scale: 0.94 },
  enter: { opacity: 1, scale: 1, transition: { duration: 0.18, ease: TAUT_EASE } },
  exit: { opacity: 0, scale: 0.94, transition: { duration: 0.14, ease: TAUT_EASE } },
};

const KEY_ITEM_VARIANTS = {
  initial: { opacity: 0, y: 4 },
  enter: { opacity: 1, y: 0, transition: { duration: 0.18, ease: TAUT_EASE } },
  exit: { opacity: 0, y: -4, transition: { duration: 0.14, ease: TAUT_EASE } },
};

const BYOKModelsSection: React.FC<BYOKModelsSectionProps> = ({
  models,
  selectedModel,
  draftModel,
  protocol,
  onDraftModelChange,
  onSelectModel,
  onAddModel,
  onRemoveModel,
}) => (
  <div className="space-y-2">
    <div className="flex items-center justify-between">
      <label htmlFor="model-input" className="block text-xs font-extrabold text-zinc-700 dark:text-zinc-300">
        Nama Model
      </label>
      <span className="text-[11px] text-zinc-600 dark:text-zinc-400 font-medium">
        Klik chip untuk memilih model aktif
      </span>
    </div>

    <div className="flex flex-wrap gap-2 empty:hidden">
      <AnimatePresence initial={false}>
        {models.map((m) => {
          const isActiveModel = selectedModel === m;
          return (
            <motion.div
              key={m}
              variants={MODEL_CHIP_VARIANTS}
              initial="initial"
              animate="enter"
              exit="exit"
              className={`inline-flex items-center rounded-xl border transition-colors ${
                isActiveModel
                  ? 'bg-teal-600 border-teal-600 text-white shadow-sm'
                  : 'bg-white dark:bg-[#0c0c0e] border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectModel(m)}
                aria-pressed={isActiveModel}
                className="px-3 py-1.5 text-xs font-bold min-h-[38px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/70 rounded-l-xl"
              >
                {m}
              </button>
              <button
                type="button"
                onClick={() => onRemoveModel(m)}
                aria-label={`Hapus model ${m}`}
                className={`px-2 py-1.5 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-r-xl transition-colors ${
                  isActiveModel
                    ? 'hover:bg-teal-700 text-white'
                    : 'hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-400'
                }`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>

    <div className="flex flex-col sm:flex-row gap-2">
      <input
        id="model-input"
        type="text"
        value={draftModel}
        onChange={(e) => onDraftModelChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onAddModel();
          }
        }}
        placeholder={protocol === 'ANTHROPIC' ? 'claude-3-5-haiku-20241022' : 'gpt-4o-mini'}
        className="flex-1 bg-white dark:bg-[#0c0c0e] border border-zinc-300 dark:border-zinc-800 focus:border-teal-600 dark:focus:border-teal-500 rounded-2xl px-4 py-2.5 text-xs text-zinc-900 dark:text-zinc-100 placeholder-zinc-500 outline-none font-medium min-h-[38px]"
      />
      <Button
        size="sm"
        variant="flat"
        onPress={onAddModel}
        isDisabled={!draftModel.trim()}
        className="bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 border border-zinc-300 dark:border-zinc-700 rounded-xl text-xs font-extrabold min-h-[38px] px-3.5"
      >
        + Tambah Model
      </Button>
    </div>
    <p className="text-[11px] text-zinc-600 dark:text-zinc-400 font-medium">
      Contoh: {protocol === 'ANTHROPIC' ? 'claude-3-5-haiku-20241022, claude-3-5-sonnet-latest' : 'gpt-4o-mini, gpt-4o, deepseek-chat'}
    </p>
  </div>
);

interface BYOKKeysSectionProps {
  keys: DraftBYOKKey[];
  activeKeyId: string | null;
  draftKeyLabel: string;
  draftApiKey: string;
  showKey: boolean;
  isValidating: boolean;
  protocol: AIProtocolType;
  onDraftKeyLabelChange: (val: string) => void;
  onDraftApiKeyChange: (val: string) => void;
  onToggleShowKey: () => void;
  onAddKey: () => void;
  onActivateKey: (keyId: string) => void;
  onValidateKeyItem: (key: DraftBYOKKey) => void;
  onRemoveKey: (keyId: string) => void;
}

const BYOKKeysSection: React.FC<BYOKKeysSectionProps> = ({
  keys,
  activeKeyId,
  draftKeyLabel,
  draftApiKey,
  showKey,
  isValidating,
  protocol,
  onDraftKeyLabelChange,
  onDraftApiKeyChange,
  onToggleShowKey,
  onAddKey,
  onActivateKey,
  onValidateKeyItem,
  onRemoveKey,
}) => (
  <div className="space-y-3">
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs font-extrabold text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
        <KeyRound className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
        Daftar Kunci API (Manual Active Key)
      </span>
      <span className="text-[11px] text-zinc-600 dark:text-zinc-400 font-medium">
        Tanpa rotasi otomatis
      </span>
    </div>

    <div className="space-y-2 empty:hidden">
      <AnimatePresence initial={false}>
        {keys.map((k) => {
          const isActive = k.id === activeKeyId;
          return (
            <motion.div
              key={k.id}
              variants={KEY_ITEM_VARIANTS}
              initial="initial"
              animate="enter"
              exit="exit"
              className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                isActive
                  ? 'bg-teal-50 dark:bg-teal-500/10 border-teal-600 dark:border-teal-500/50'
                  : 'bg-white dark:bg-[#0c0c0e] border-zinc-200 dark:border-zinc-800'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-extrabold text-zinc-900 dark:text-zinc-100 truncate">
                  {k.label}
                </span>
                <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800">
                  {k.key_hint || '...'}
                </span>
                {isActive && (
                  <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-teal-600 text-white">
                    Aktif
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!isActive && (
                  <Button
                    size="sm"
                    variant="flat"
                    aria-label={`Aktifkan Key ${k.label}`}
                    onPress={() => onActivateKey(k.id)}
                    className="bg-teal-600/10 dark:bg-teal-500/15 hover:bg-teal-600/20 text-teal-800 dark:text-teal-300 border border-teal-600/30 rounded-xl text-[11px] font-extrabold min-h-[38px] px-3"
                  >
                    Aktifkan Key
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="flat"
                  aria-label={`Uji ${k.label}`}
                  isDisabled={isValidating}
                  onPress={() => onValidateKeyItem(k)}
                  className="bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 border border-zinc-300 dark:border-zinc-700 rounded-xl text-[11px] font-extrabold min-h-[38px] px-3"
                >
                  Uji
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  aria-label={`Hapus ${k.label}`}
                  onPress={() => onRemoveKey(k.id)}
                  className="bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 rounded-xl text-[11px] font-extrabold min-h-[38px] px-2.5"
                >
                  Hapus
                </Button>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
      <div>
        <label htmlFor="key-label-input" className="block text-[11px] font-extrabold text-zinc-700 dark:text-zinc-300 mb-1">
          Label Kunci
        </label>
        <input
          id="key-label-input"
          type="text"
          value={draftKeyLabel}
          onChange={(e) => onDraftKeyLabelChange(e.target.value)}
          placeholder="mis. Key Utama"
          className="w-full bg-white dark:bg-[#0c0c0e] border border-zinc-300 dark:border-zinc-800 focus:border-teal-600 dark:focus:border-teal-500 rounded-2xl px-3.5 py-2 text-xs text-zinc-900 dark:text-zinc-100 placeholder-zinc-500 outline-none font-medium min-h-[38px]"
        />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor="api-key-input" className="block text-[11px] font-extrabold text-zinc-700 dark:text-zinc-300 mb-1">
          Kunci API (API Key)
        </label>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <input
              id="api-key-input"
              type={showKey ? 'text' : 'password'}
              value={draftApiKey}
              onChange={(e) => onDraftApiKeyChange(e.target.value)}
              placeholder={
                keys.length > 0
                  ? 'Tambah kunci baru (tersimpan tetap aman)'
                  : 'Masukkan kunci API Anda'
              }
              className="w-full bg-white dark:bg-[#0c0c0e] border border-zinc-300 dark:border-zinc-800 focus:border-teal-600 dark:focus:border-teal-500 rounded-2xl px-4 py-2 text-xs text-zinc-900 dark:text-zinc-100 placeholder-zinc-500 outline-none font-medium pr-10 min-h-[38px]"
            />
            <Button
              isIconOnly
              size="sm"
              variant="light"
              onPress={onToggleShowKey}
              aria-label={showKey ? 'Sembunyikan API key' : 'Tampilkan API key'}
              className="absolute right-1 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white min-w-[38px] min-h-[38px] flex items-center justify-center p-0 bg-transparent"
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </Button>
          </div>
          <Button
            size="sm"
            variant="flat"
            onPress={onAddKey}
            isDisabled={!draftApiKey.trim()}
            className="bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 border border-zinc-300 dark:border-zinc-700 rounded-xl text-xs font-extrabold min-h-[38px] px-3 shrink-0"
          >
            + Tambah Key
          </Button>
        </div>
      </div>
    </div>

    <div className="flex justify-end">
      {protocol === 'ANTHROPIC' ? (
        <a
          href="https://console.anthropic.com/settings/keys"
          target="_blank"
          rel="noopener noreferrer"
          className="text-[11px] text-teal-800 dark:text-teal-300 hover:underline inline-flex items-center gap-1 font-bold"
        >
          Dapatkan API Key di Anthropic Console
          <ExternalLink className="w-2.5 h-2.5" />
        </a>
      ) : (
        <span className="text-[11px] text-zinc-600 dark:text-zinc-400 font-medium inline-flex items-center gap-1">
          Dapatkan API Key di penyedia endpoint Anda (mis.{' '}
          <a
            href="https://platform.openai.com/api-keys"
            target="_blank"
            rel="noopener noreferrer"
            className="text-teal-800 dark:text-teal-300 hover:underline inline-flex items-center gap-0.5 font-bold"
          >
            OpenAI <ExternalLink className="w-2 h-2" />
          </a>
          ,{' '}
          <a
            href="https://console.groq.com/keys"
            target="_blank"
            rel="noopener noreferrer"
            className="text-teal-800 dark:text-teal-300 hover:underline inline-flex items-center gap-0.5 font-bold"
          >
            Groq <ExternalLink className="w-2 h-2" />
          </a>
          )
        </span>
      )}
    </div>
  </div>
);

interface CycleThresholdTabProps {
  monthlyCycleDay: number;
  safeRunwayThreshold: number;
  isSavingProfile: boolean;
  onCycleDayChange: (val: number) => void;
  onThresholdChange: (val: number) => void;
  onSaveProfile: () => void;
}

const CycleThresholdTabContent: React.FC<CycleThresholdTabProps> = ({
  monthlyCycleDay,
  safeRunwayThreshold,
  isSavingProfile,
  onCycleDayChange,
  onThresholdChange,
  onSaveProfile,
}) => (
  <div className="space-y-4 pt-1">
    <div className="p-4 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800/80 rounded-2xl space-y-4">
      <div>
        <label htmlFor="monthly-cycle-day-input" className="block text-xs font-extrabold text-zinc-800 dark:text-zinc-200 mb-1">
          Tanggal Awal Siklus / Gajian Bulanan
        </label>
        <p className="text-[11px] text-zinc-600 dark:text-zinc-400 font-medium mb-2.5 leading-relaxed">
          Menandai tanggal gajian tiap bulan (1–31) untuk menghitung sisa hari siklus. Nominal gaji dicatat melalui transaksi Pemasukan agar saldo rekening tetap riil.
        </p>
        <div className="flex items-center gap-3">
          <input
            id="monthly-cycle-day-input"
            type="number"
            min={1}
            max={31}
            value={monthlyCycleDay}
            onChange={(e) => onCycleDayChange(parseInt(e.target.value, 10) || 1)}
            className="w-28 bg-white dark:bg-[#0c0c0e] border border-zinc-300 dark:border-zinc-800 focus:border-teal-600 dark:focus:border-teal-500 rounded-2xl px-3.5 py-2.5 text-xs text-zinc-900 dark:text-zinc-100 outline-none font-mono font-bold min-h-[38px]"
          />
          <span className="text-xs text-zinc-700 dark:text-zinc-300 font-bold">
            Tiap tanggal {monthlyCycleDay} per bulan
          </span>
        </div>
      </div>

      <div className="border-t border-zinc-200 dark:border-zinc-800/80 pt-4">
        <label htmlFor="safe-runway-threshold-input" className="block text-xs font-extrabold text-zinc-800 dark:text-zinc-200 mb-1">
          Batas Minimum Alarm Harian (Status Waspada)
        </label>
        <p className="text-[11px] text-zinc-600 dark:text-zinc-400 font-medium mb-2.5 leading-relaxed">
          Bukan jatah belanja harian Anda — jatah harian dihitung otomatis dari Uang Bebas ÷ Sisa Hari. Jika jatah harian turun di bawah nominal ini, status berubah menjadi Waspada.
        </p>
        <div className="space-y-2">
          <div className="relative">
            <span className="absolute left-4 top-2.5 text-xs text-zinc-600 dark:text-zinc-400 font-mono font-bold">Rp</span>
            <input
              id="safe-runway-threshold-input"
              type="number"
              min={1000}
              step={1000}
              value={safeRunwayThreshold}
              onChange={(e) => onThresholdChange(parseFloat(e.target.value) || 0)}
              className="w-full bg-white dark:bg-[#0c0c0e] border border-zinc-300 dark:border-zinc-800 focus:border-teal-600 dark:focus:border-teal-500 rounded-2xl pl-11 pr-4 py-2.5 text-xs text-zinc-900 dark:text-zinc-100 outline-none font-mono font-bold min-h-[38px]"
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-zinc-700 dark:text-zinc-300 bg-white dark:bg-[#0c0c0e] p-3 rounded-xl border border-zinc-200 dark:border-zinc-800">
            <span className="font-semibold">Pratinjau Batas Alarm Waspada:</span>
            <span className="font-extrabold text-emerald-700 dark:text-emerald-400 font-mono tabular-nums">
              Rp {Number(safeRunwayThreshold || 0).toLocaleString('id-ID')} / hari
            </span>
          </div>
        </div>
      </div>
    </div>

    <div className="pt-2 flex justify-end">
      <Button
        size="sm"
        onPress={onSaveProfile}
        isDisabled={isSavingProfile}
        className="bg-teal-600 hover:bg-teal-500 text-white font-extrabold rounded-xl text-xs px-5 min-h-[38px] shadow-md shadow-teal-950/20 focus-visible:ring-2 focus-visible:ring-teal-500/70"
      >
        {isSavingProfile ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Simpan Preferensi Siklus'}
      </Button>
    </div>
  </div>
);

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  onSettingsUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<'telegram' | 'ai' | 'profile'>('telegram');
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [isGeneratingCode, setIsGeneratingCode] = useState<boolean>(false);
  const [isCopied, setIsCopied] = useState<boolean>(false);
  const [isUnlinking, setIsUnlinking] = useState<boolean>(false);
  const [isConfirmingUnlink, setIsConfirmingUnlink] = useState<boolean>(false);

  // Profile cycle & runway threshold form state
  const [monthlyCycleDay, setMonthlyCycleDay] = useState<number>(1);
  const [safeRunwayThreshold, setSafeRunwayThreshold] = useState<number>(30000);
  const [isSavingProfile, setIsSavingProfile] = useState<boolean>(false);

  // AI multi-profile BYOK state
  const [isCustomAi, setIsCustomAi] = useState<boolean>(false);
  const [profiles, setProfiles] = useState<DraftBYOKProfile[]>([]);
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [draftModel, setDraftModel] = useState<string>('');
  const [draftKeyLabel, setDraftKeyLabel] = useState<string>('');
  const [draftApiKey, setDraftApiKey] = useState<string>('');
  const [showKey, setShowKey] = useState<boolean>(false);
  const [isValidating, setIsValidating] = useState<boolean>(false);
  const [validationResult, setValidationResult] = useState<{ valid: boolean; message: string } | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [feedbackMsg, setFeedbackMsg] = useState<{ isError: boolean; text: string } | null>(null);

  const editingProfile = profiles.find((p) => p.id === editingProfileId) ?? null;

  const updateEditingProfile = (updater: (profile: DraftBYOKProfile) => DraftBYOKProfile) => {
    if (!editingProfileId) return;
    setProfiles((prev) => prev.map((p) => (p.id === editingProfileId ? updater(p) : p)));
  };

  const fetchSettings = useCallback(async () => {
    try {
      setIsLoading(true);
      const data = await getSettings();
      setSettings(data);
      setIsCustomAi(data.ai.is_custom_ai_enabled);
      const hydrated = hydrateProfilesFromAI(data.ai);
      if (data.ai.is_custom_ai_enabled && hydrated.profiles.length === 0) {
        const defaultProf = createEmptyProfile(1);
        setProfiles([defaultProf]);
        setEditingProfileId(defaultProf.id);
        setSelectedModel('');
      } else {
        setProfiles(hydrated.profiles);
        setEditingProfileId(hydrated.activeProfileId);
        setSelectedModel(hydrated.activeModel);
      }
      if (data.profile) {
        setMonthlyCycleDay(data.profile.monthly_cycle_day ?? 1);
        setSafeRunwayThreshold(data.profile.safe_runway_threshold ?? 30000);
      }
    } catch (err: any) {
      setFeedbackMsg({ isError: true, text: err?.message || 'Gagal memuat pengaturan.' });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      fetchSettings();
      setValidationResult(null);
      setFeedbackMsg(null);
      setPairingCode(null);
      setIsConfirmingUnlink(false);
      setDraftModel('');
      setDraftKeyLabel('');
      setDraftApiKey('');
    }
  }, [isOpen, fetchSettings]);

  const hasOpened = useHasBeenOpened(isOpen);

  if (!hasOpened) return null;

  const clearDraftInputs = () => {
    setDraftModel('');
    setDraftKeyLabel('');
    setDraftApiKey('');
    setValidationResult(null);
  };

  const handleGeneratePairingCode = async () => {
    try {
      setIsGeneratingCode(true);
      setFeedbackMsg(null);
      const res = await getTelegramPairingCode();
      setPairingCode(res.pairing_code);
    } catch (err: any) {
      setFeedbackMsg({ isError: true, text: err?.message || 'Gagal menghasilkan kode pairing.' });
    } finally {
      setIsGeneratingCode(false);
    }
  };

  const handleCopyCode = async () => {
    if (!pairingCode) return;
    if (!navigator?.clipboard?.writeText) {
      setIsCopied(false);
      setFeedbackMsg({ isError: true, text: 'Gagal menyalin otomatis. Salin kode secara manual.' });
      return;
    }
    try {
      await navigator.clipboard.writeText(pairingCode);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    } catch {
      setIsCopied(false);
      setFeedbackMsg({ isError: true, text: 'Gagal menyalin otomatis. Salin kode secara manual.' });
    }
  };

  const handleUnlinkTelegram = async () => {
    try {
      setIsUnlinking(true);
      setFeedbackMsg(null);
      await unlinkTelegram();
      setIsConfirmingUnlink(false);
      setFeedbackMsg({ isError: false, text: 'Akun Telegram berhasil diputuskan.' });
      await fetchSettings();
      onSettingsUpdated?.();
    } catch (err: any) {
      setFeedbackMsg({ isError: true, text: err?.message || 'Gagal memutuskan hubungan Telegram.' });
    } finally {
      setIsUnlinking(false);
    }
  };

  const handleEnableCustomAi = () => {
    setIsCustomAi(true);
    setFeedbackMsg(null);
    if (profiles.length === 0) {
      const defaultProf = createEmptyProfile(1);
      setProfiles([defaultProf]);
      setEditingProfileId(defaultProf.id);
      setSelectedModel('');
    } else if (!editingProfileId) {
      setEditingProfileId(profiles[0].id);
      setSelectedModel(profiles[0].models[0] ?? '');
    }
  };

  const handleSelectProfile = (profile: DraftBYOKProfile) => {
    setEditingProfileId(profile.id);
    const preferredModel =
      settings?.ai.active_profile_id === profile.id &&
      settings.ai.model &&
      profile.models.includes(settings.ai.model)
        ? settings.ai.model
        : profile.models[0] ?? '';
    setSelectedModel(preferredModel);
    clearDraftInputs();
  };

  const handleAddProfile = () => {
    const newProf = createEmptyProfile(profiles.length + 1);
    setProfiles((prev) => [...prev, newProf]);
    setEditingProfileId(newProf.id);
    setSelectedModel('');
    clearDraftInputs();
  };

  const handleDeleteProfile = (profileId: string) => {
    const remaining = profiles.filter((p) => p.id !== profileId);
    setProfiles(remaining);
    if (remaining.length > 0) {
      setEditingProfileId(remaining[0].id);
      setSelectedModel(remaining[0].models[0] ?? '');
    } else {
      setEditingProfileId(null);
      setSelectedModel('');
    }
    clearDraftInputs();
  };

  const handleAddModel = () => {
    const cleaned = draftModel.trim();
    if (!cleaned || !editingProfile) return;
    if (!editingProfile.models.includes(cleaned)) {
      updateEditingProfile((p) => ({ ...p, models: [...p.models, cleaned] }));
    }
    setSelectedModel(cleaned);
    setDraftModel('');
  };

  const handleRemoveModel = (modelName: string) => {
    if (!editingProfile) return;
    const nextModels = editingProfile.models.filter((m) => m !== modelName);
    updateEditingProfile((p) => ({ ...p, models: nextModels }));
    if (selectedModel === modelName) {
      setSelectedModel(nextModels[0] ?? '');
    }
  };

  const handleAddKey = () => {
    const rawKey = draftApiKey.trim();
    if (!rawKey || !editingProfile) return;
    const newKey: DraftBYOKKey = {
      id: generateLocalId('key'),
      label: draftKeyLabel.trim() || `Key ${editingProfile.keys.length + 1}`,
      key_hint: maskDraftKeyHint(rawKey),
      api_key: rawKey,
      is_saved: false,
    };
    updateEditingProfile((p) => ({
      ...p,
      keys: [...p.keys, newKey],
      active_key_id: p.active_key_id ?? newKey.id,
    }));
    setDraftKeyLabel('');
    setDraftApiKey('');
    setValidationResult(null);
  };

  const handleRemoveKey = (keyId: string) => {
    if (!editingProfile) return;
    updateEditingProfile((p) => {
      const remaining = p.keys.filter((k) => k.id !== keyId);
      const nextActive =
        p.active_key_id === keyId ? remaining[0]?.id ?? null : p.active_key_id;
      return { ...p, keys: remaining, active_key_id: nextActive };
    });
    setValidationResult(null);
  };

  const runKeyValidation = async (targetKey?: DraftBYOKKey) => {
    if (!editingProfile) return;
    const cleanUrl = editingProfile.base_url.trim();
    if (!cleanUrl) {
      setValidationResult({ valid: false, message: 'Base URL wajib diisi untuk menguji koneksi.' });
      return;
    }
    if (!cleanUrl.startsWith('https://')) {
      setValidationResult({ valid: false, message: 'Base URL harus menggunakan protokol HTTPS (https://).' });
      return;
    }

    const modelToTest = draftModel.trim() || selectedModel || editingProfile.models[0] || undefined;
    const typedKey = draftApiKey.trim();
    const resolvedKey =
      targetKey ??
      (typedKey
        ? undefined
        : editingProfile.keys.find((k) => k.id === editingProfile.active_key_id) ?? editingProfile.keys[0]);

    if (!resolvedKey && !typedKey) {
      setValidationResult({ valid: false, message: 'Kunci API wajib diisi untuk menguji koneksi.' });
      return;
    }

    try {
      setIsValidating(true);
      setValidationResult(null);
      const payload = resolvedKey
        ? resolvedKey.api_key
          ? {
              protocol: editingProfile.protocol,
              base_url: cleanUrl,
              model: modelToTest,
              api_key: resolvedKey.api_key,
            }
          : {
              protocol: editingProfile.protocol,
              base_url: cleanUrl,
              model: modelToTest,
              profile_id: editingProfile.id,
              key_id: resolvedKey.id,
            }
        : {
            protocol: editingProfile.protocol,
            base_url: cleanUrl,
            model: modelToTest,
            api_key: typedKey,
          };
      const res = await validateAIKey(payload);
      setValidationResult(res);
    } catch (err: any) {
      setValidationResult({ valid: false, message: err?.message || 'Validasi koneksi gagal.' });
    } finally {
      setIsValidating(false);
    }
  };

  const handleSaveAISettings = async () => {
    if (!isCustomAi) {
      const preservableProfiles = profiles.filter(
        (p) => p.base_url.trim().startsWith('https://') && p.keys.length > 0
      );
      try {
        setIsSaving(true);
        setFeedbackMsg(null);
        await updateAISettings({
          is_custom_ai_enabled: false,
          provider: 'SYSTEM',
          active_profile_id: null,
          model: 'gemini-2.5-flash',
          profiles: toProfileInputs(preservableProfiles),
        });
        setFeedbackMsg({ isError: false, text: 'Pengaturan AI berhasil disimpan.' });
        clearDraftInputs();
        await fetchSettings();
        onSettingsUpdated?.();
      } catch (err: any) {
        setFeedbackMsg({ isError: true, text: err?.message || 'Gagal menyimpan pengaturan AI.' });
      } finally {
        setIsSaving(false);
      }
      return;
    }

    if (!editingProfile) {
      setFeedbackMsg({ isError: true, text: 'Tambahkan minimal satu profil BYOK sebelum menyimpan.' });
      return;
    }

    const mergedActive = mergeDraftInputsIntoProfile(
      editingProfile,
      draftModel,
      draftKeyLabel,
      draftApiKey,
      selectedModel
    );
    const workingProfiles = profiles.map((p) =>
      p.id === editingProfile.id ? mergedActive.profile : p
    );

    const validationError = validateProfilesForSave(workingProfiles);
    if (validationError) {
      setFeedbackMsg({ isError: true, text: validationError });
      return;
    }

    try {
      setIsSaving(true);
      setFeedbackMsg(null);
      await updateAISettings({
        is_custom_ai_enabled: true,
        provider: 'CUSTOM',
        active_profile_id: mergedActive.profile.id,
        model: mergedActive.activeModel,
        profiles: toProfileInputs(workingProfiles),
      });
      setFeedbackMsg({ isError: false, text: 'Pengaturan AI berhasil disimpan.' });
      clearDraftInputs();
      await fetchSettings();
      onSettingsUpdated?.();
    } catch (err: any) {
      setFeedbackMsg({ isError: true, text: err?.message || 'Gagal menyimpan pengaturan AI.' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveProfile = async () => {
    const cycleDay = Number(monthlyCycleDay);
    const threshold = Number(safeRunwayThreshold);

    if (isNaN(cycleDay) || cycleDay < 1 || cycleDay > 31) {
      setFeedbackMsg({ isError: true, text: 'Hari siklus bulanan harus antara tanggal 1 dan 31.' });
      return;
    }
    if (isNaN(threshold) || threshold <= 0) {
      setFeedbackMsg({ isError: true, text: 'Ambang batas runway aman harus lebih besar dari 0.' });
      return;
    }

    try {
      setIsSavingProfile(true);
      setFeedbackMsg(null);
      await updateUserProfile({
        monthly_cycle_day: cycleDay,
        safe_runway_threshold: threshold,
      });
      setFeedbackMsg({ isError: false, text: 'Preferensi siklus dan ambang batas berhasil disimpan.' });
      await fetchSettings();
      onSettingsUpdated?.();
    } catch (err: any) {
      setFeedbackMsg({ isError: true, text: err?.message || 'Gagal menyimpan preferensi profil.' });
    } finally {
      setIsSavingProfile(false);
    }
  };

  const canTestConnection = Boolean(
    editingProfile &&
      editingProfile.base_url.trim() &&
      (draftApiKey.trim() || editingProfile.keys.length > 0)
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      backdrop="blur"
      motionProps={MODAL_MOTION_PROPS}
      classNames={{
        base: 'bg-white dark:bg-[#141417] border border-zinc-200 dark:border-zinc-800/80 text-zinc-900 dark:text-zinc-100 max-w-2xl max-h-[90vh] overflow-y-auto rounded-[28px] shadow-2xl shadow-black/15 text-left select-none selection:bg-teal-500/30',
        backdrop: 'bg-black/60 backdrop-blur-md',
        closeButton: 'hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white rounded-xl',
      }}
    >
      <ModalContent>
        {() => (
          <div>
            <ModalHeader>
              <div className="flex items-center justify-between w-full pr-6">
                <div>
                  <h3 className="font-extrabold text-base sm:text-lg text-zinc-900 dark:text-white">
                    Pengaturan Akun &amp; Sistem
                  </h3>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 font-medium mt-0.5">
                    Kelola integrasi bot Telegram, multi-profil AI (BYOK), dan siklus finansial
                  </p>
                </div>
                {isLoading && <Loader2 className="w-4 h-4 text-teal-600 dark:text-teal-400 animate-spin" />}
              </div>
            </ModalHeader>

            <ModalBody className="pb-6 space-y-4">
              {feedbackMsg && (
                <div
                  role={feedbackMsg.isError ? 'alert' : 'status'}
                  aria-live="polite"
                  className={`p-3.5 rounded-2xl text-xs font-semibold flex items-center gap-2 ${
                    feedbackMsg.isError
                      ? 'bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
                      : 'bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {feedbackMsg.isError ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
                  <span>{feedbackMsg.text}</span>
                </div>
              )}

              {/* Navigation Tabs */}
              <LayoutGroup id="settings-modal-tabs">
                <div className="relative grid grid-cols-3 gap-2 bg-zinc-100 dark:bg-zinc-900/60 p-1.5 rounded-2xl border border-zinc-200 dark:border-zinc-800/80 text-xs overflow-hidden">
                  {(
                    [
                      { id: 'telegram', icon: Send, desktopLabel: 'Integrasi Telegram', mobileLabel: 'Telegram' },
                      { id: 'ai', icon: Bot, desktopLabel: 'Model & Kunci AI (BYOK)', mobileLabel: 'AI BYOK' },
                      { id: 'profile', icon: Calendar, desktopLabel: 'Siklus & Ambang Batas', mobileLabel: 'Siklus' },
                    ] as const
                  ).map((tab) => {
                    const isActive = activeTab === tab.id;
                    const Icon = tab.icon;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        aria-pressed={isActive}
                        className={`relative py-2 px-3 rounded-xl font-extrabold transition-colors flex items-center justify-center gap-2 min-h-[38px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/70 ${
                          isActive
                            ? 'text-white'
                            : 'text-zinc-700 dark:text-zinc-400 hover:text-teal-700 dark:hover:text-teal-300 bg-transparent'
                        }`}
                      >
                        {isActive && (
                          <motion.div
                            layoutId="settings-tab-pill"
                            data-testid="settings-tab-pill"
                            transition={PILL_SPRING}
                            className="absolute inset-0 rounded-xl bg-teal-600 shadow-md shadow-teal-950/20 pointer-events-none"
                          />
                        )}
                        <span className="relative z-10 inline-flex items-center gap-2">
                          <Icon className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">{tab.desktopLabel}</span>
                          <span className="sm:hidden">{tab.mobileLabel}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </LayoutGroup>

              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={activeTab}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.15, ease: TAUT_EASE }}
                >
                  {activeTab === 'telegram' && (
                    <TelegramTabContent
                      settings={settings}
                      pairingCode={pairingCode}
                      isGeneratingCode={isGeneratingCode}
                      isCopied={isCopied}
                      isUnlinking={isUnlinking}
                      isConfirmingUnlink={isConfirmingUnlink}
                      onGenerateCode={handleGeneratePairingCode}
                      onCopyCode={handleCopyCode}
                      onRequestUnlink={() => setIsConfirmingUnlink(true)}
                      onCancelUnlink={() => setIsConfirmingUnlink(false)}
                      onConfirmUnlink={handleUnlinkTelegram}
                    />
                  )}

                  {activeTab === 'ai' && (
                <div className="space-y-4 pt-1">
                  {/* Mode Toggles */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Button
                      variant="flat"
                      onPress={() => {
                        setIsCustomAi(false);
                        setFeedbackMsg(null);
                      }}
                      className={`p-3.5 rounded-2xl border text-left transition-all h-auto block min-h-[76px] ${
                        !isCustomAi
                          ? 'bg-teal-50 dark:bg-teal-500/10 border-teal-600 dark:border-teal-500 shadow-sm'
                          : 'bg-zinc-50 dark:bg-zinc-900/60 border-zinc-200 dark:border-zinc-800/80'
                      }`}
                    >
                      <div className="flex items-center gap-2 mb-1.5">
                        <Server className={`w-4 h-4 ${!isCustomAi ? 'text-teal-700 dark:text-teal-400' : 'text-zinc-500 dark:text-zinc-400'}`} />
                        <span className="text-xs font-extrabold text-zinc-900 dark:text-white">Shared Platform</span>
                      </div>
                      <p className="text-[11px] text-zinc-600 dark:text-zinc-400 leading-relaxed font-medium whitespace-normal">
                        Kuota AI gratis bersama dari Rezekify. Tanpa konfigurasi.
                      </p>
                    </Button>

                    <Button
                      variant="flat"
                      onPress={handleEnableCustomAi}
                      className={`p-3.5 rounded-2xl border text-left transition-all h-auto block min-h-[76px] ${
                        isCustomAi
                          ? 'bg-teal-50 dark:bg-teal-500/10 border-teal-600 dark:border-teal-500 shadow-sm'
                          : 'bg-zinc-50 dark:bg-zinc-900/60 border-zinc-200 dark:border-zinc-800/80'
                      }`}
                    >
                      <div className="flex items-center gap-2 mb-1.5">
                        <Radio className={`w-4 h-4 ${isCustomAi ? 'text-teal-700 dark:text-teal-400' : 'text-zinc-500 dark:text-zinc-400'}`} />
                        <span className="text-xs font-extrabold text-zinc-900 dark:text-white">Bring Your Own Key</span>
                        {isCustomAi && editingProfile && (
                          <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-teal-600/15 text-teal-800 dark:text-teal-300 border border-teal-600/30">
                            {editingProfile.protocol === 'OPENAI' ? 'OpenAI-compat' : 'Anthropic-compat'}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-zinc-600 dark:text-zinc-400 leading-relaxed font-medium whitespace-normal">
                        Kelola beberapa profil endpoint (OpenAI/Anthropic), model, dan API key pribadi Anda.
                      </p>
                    </Button>
                  </div>

                  {isCustomAi && (
                    <div className="space-y-4 p-4 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800/80 rounded-2xl">
                      {/* Profile Selector Bar */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <AnimatePresence initial={false}>
                            {profiles.map((prof) => {
                              const isSelected = prof.id === editingProfileId;
                              return (
                                <motion.div
                                  key={prof.id}
                                  initial={{ opacity: 0, scale: 0.94 }}
                                  animate={{ opacity: 1, scale: 1 }}
                                  exit={{ opacity: 0, scale: 0.94 }}
                                  transition={{ duration: 0.14, ease: TAUT_EASE }}
                                >
                                  <Button
                                    size="sm"
                                    variant="flat"
                                    onPress={() => handleSelectProfile(prof)}
                                    className={`rounded-xl text-xs font-extrabold min-h-[38px] px-3 border transition-all ${
                                      isSelected
                                        ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                                        : 'bg-white dark:bg-[#0c0c0e] text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                                    }`}
                                  >
                                    {prof.name.trim() || 'Profil Baru'}
                                  </Button>
                                </motion.div>
                              );
                            })}
                          </AnimatePresence>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="flat"
                            onPress={handleAddProfile}
                            className="bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 border border-zinc-300 dark:border-zinc-700 rounded-xl text-xs font-extrabold min-h-[38px] px-3"
                          >
                            <Plus className="w-3.5 h-3.5 mr-1" />
                            + Tambah Profil
                          </Button>
                          {editingProfile && (
                            <Button
                              size="sm"
                              variant="flat"
                              aria-label="Hapus Profil"
                              onPress={() => handleDeleteProfile(editingProfile.id)}
                              className="bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 rounded-xl text-xs font-extrabold min-h-[38px] px-3"
                            >
                              <Trash2 className="w-3.5 h-3.5 mr-1" />
                              Hapus Profil
                            </Button>
                          )}
                        </div>
                      </div>

                      {!editingProfile ? (
                        <div className="py-6 text-center space-y-3">
                          <p className="text-xs text-zinc-600 dark:text-zinc-400 font-medium">
                            Belum ada profil BYOK. Tambahkan profil untuk mulai mengatur endpoint &amp; kunci API.
                          </p>
                          <Button
                            size="sm"
                            onPress={handleAddProfile}
                            className="bg-teal-600 hover:bg-teal-500 text-white font-extrabold rounded-xl text-xs min-h-[38px] px-4"
                          >
                            + Tambah Profil
                          </Button>
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {/* Profile Name */}
                          <div>
                            <label htmlFor="profile-name-input" className="block text-xs font-extrabold text-zinc-700 dark:text-zinc-300 mb-1.5">
                              Nama Profil
                            </label>
                            <input
                              id="profile-name-input"
                              type="text"
                              value={editingProfile.name}
                              onChange={(e) =>
                                updateEditingProfile((p) => ({ ...p, name: e.target.value }))
                              }
                              placeholder="mis. OpenAI Personal"
                              className="w-full bg-white dark:bg-[#0c0c0e] border border-zinc-300 dark:border-zinc-800 focus:border-teal-600 dark:focus:border-teal-500 rounded-2xl px-4 py-2.5 text-xs text-zinc-900 dark:text-zinc-100 placeholder-zinc-500 outline-none font-medium min-h-[38px]"
                            />
                          </div>

                          {/* Protocol Selector */}
                          <div>
                            <label className="block text-xs font-extrabold text-zinc-700 dark:text-zinc-300 mb-1.5">
                              Protokol Endpoint
                            </label>
                            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Protokol Endpoint">
                              <Button
                                role="radio"
                                aria-checked={editingProfile.protocol === 'OPENAI'}
                                onPress={() => {
                                  updateEditingProfile((p) => ({ ...p, protocol: 'OPENAI' }));
                                  setValidationResult(null);
                                }}
                                className={`py-2 px-3 rounded-xl text-xs font-extrabold border transition-all min-h-[40px] flex items-center justify-center ${
                                  editingProfile.protocol === 'OPENAI'
                                    ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                                    : 'bg-white dark:bg-[#0c0c0e] text-zinc-700 dark:text-zinc-400 border-zinc-300 dark:border-zinc-800'
                                }`}
                              >
                                OpenAI-compatible
                              </Button>
                              <Button
                                role="radio"
                                aria-checked={editingProfile.protocol === 'ANTHROPIC'}
                                onPress={() => {
                                  updateEditingProfile((p) => ({ ...p, protocol: 'ANTHROPIC' }));
                                  setValidationResult(null);
                                }}
                                className={`py-2 px-3 rounded-xl text-xs font-extrabold border transition-all min-h-[40px] flex items-center justify-center ${
                                  editingProfile.protocol === 'ANTHROPIC'
                                    ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                                    : 'bg-white dark:bg-[#0c0c0e] text-zinc-700 dark:text-zinc-400 border-zinc-300 dark:border-zinc-800'
                                }`}
                              >
                                Anthropic-compatible
                              </Button>
                            </div>
                          </div>

                          {/* Base URL Input */}
                          <div>
                            <label htmlFor="base-url-input" className="block text-xs font-extrabold text-zinc-700 dark:text-zinc-300 mb-1.5">
                              Base URL Endpoint
                            </label>
                            <input
                              id="base-url-input"
                              type="url"
                              value={editingProfile.base_url}
                              onChange={(e) =>
                                updateEditingProfile((p) => ({ ...p, base_url: e.target.value }))
                              }
                              placeholder={
                                editingProfile.protocol === 'ANTHROPIC'
                                  ? 'https://api.anthropic.com'
                                  : 'https://api.openai.com/v1'
                              }
                              className="w-full bg-white dark:bg-[#0c0c0e] border border-zinc-300 dark:border-zinc-800 focus:border-teal-600 dark:focus:border-teal-500 rounded-2xl px-4 py-2.5 text-xs text-zinc-900 dark:text-zinc-100 placeholder-zinc-500 outline-none font-medium min-h-[38px]"
                            />
                            <p className="text-[11px] text-zinc-600 dark:text-zinc-400 font-medium mt-1">
                              Harus diawali https:// (contoh:{' '}
                              {editingProfile.protocol === 'ANTHROPIC'
                                ? 'https://api.anthropic.com'
                                : 'https://api.openai.com/v1, https://api.groq.com/openai/v1'}
                              )
                            </p>
                          </div>

                          <BYOKModelsSection
                            models={editingProfile.models}
                            selectedModel={selectedModel}
                            draftModel={draftModel}
                            protocol={editingProfile.protocol}
                            onDraftModelChange={setDraftModel}
                            onSelectModel={setSelectedModel}
                            onAddModel={handleAddModel}
                            onRemoveModel={handleRemoveModel}
                          />

                          <BYOKKeysSection
                            keys={editingProfile.keys}
                            activeKeyId={editingProfile.active_key_id}
                            draftKeyLabel={draftKeyLabel}
                            draftApiKey={draftApiKey}
                            showKey={showKey}
                            isValidating={isValidating}
                            protocol={editingProfile.protocol}
                            onDraftKeyLabelChange={setDraftKeyLabel}
                            onDraftApiKeyChange={setDraftApiKey}
                            onToggleShowKey={() => setShowKey((prev) => !prev)}
                            onAddKey={handleAddKey}
                            onActivateKey={(keyId) => {
                              updateEditingProfile((p) => ({ ...p, active_key_id: keyId }));
                              setValidationResult(null);
                            }}
                            onValidateKeyItem={(keyItem) => runKeyValidation(keyItem)}
                            onRemoveKey={handleRemoveKey}
                          />

                          {/* Connection Test Banner */}
                          {validationResult && (
                            <div
                              role="status"
                              aria-live="polite"
                              className={`p-3.5 rounded-2xl text-xs font-semibold flex items-center gap-2 ${
                                validationResult.valid
                                  ? 'bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
                                  : 'bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
                              }`}
                            >
                              {validationResult.valid ? (
                                <CheckCircle2 className="w-4 h-4 shrink-0" />
                              ) : (
                                <AlertCircle className="w-4 h-4 shrink-0" />
                              )}
                              <span>{validationResult.message}</span>
                            </div>
                          )}

                          <div className="pt-1 flex items-center justify-between gap-3">
                            <Button
                              size="sm"
                              variant="flat"
                              onPress={() => runKeyValidation()}
                              isDisabled={isValidating || !canTestConnection}
                              className="bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100 border border-zinc-300 dark:border-zinc-700 rounded-xl text-xs font-extrabold min-h-[38px] px-4"
                            >
                              {isValidating ? (
                                <span className="flex items-center gap-1.5">
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Menguji...
                                </span>
                              ) : (
                                'Uji Koneksi'
                              )}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="pt-2 flex justify-end">
                    <Button
                      size="sm"
                      onPress={handleSaveAISettings}
                      isDisabled={isSaving}
                      className="bg-teal-600 hover:bg-teal-500 text-white font-extrabold rounded-xl text-xs px-5 min-h-[38px] shadow-md shadow-teal-950/20 focus-visible:ring-2 focus-visible:ring-teal-500/70"
                    >
                      {isSaving ? (
                        <span className="flex items-center gap-1.5">
                          <Loader2 className="w-4 h-4 animate-spin" /> Menyimpan...
                        </span>
                      ) : (
                        'Simpan Pengaturan'
                      )}
                    </Button>
                  </div>
                </div>
              )}

                  {activeTab === 'profile' && (
                    <CycleThresholdTabContent
                      monthlyCycleDay={monthlyCycleDay}
                      safeRunwayThreshold={safeRunwayThreshold}
                      isSavingProfile={isSavingProfile}
                      onCycleDayChange={setMonthlyCycleDay}
                      onThresholdChange={setSafeRunwayThreshold}
                      onSaveProfile={handleSaveProfile}
                    />
                  )}
                </motion.div>
              </AnimatePresence>
            </ModalBody>
          </div>
        )}
      </ModalContent>
    </Modal>
  );
};
