import React, { useState } from 'react';
import { Button, Chip, Input, Select, SelectItem, Switch } from '@heroui/react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Loader2,
  Mic,
  Pencil,
  Plus,
  Radar,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  addSharedKey,
  addSharedModel,
  deleteSharedKey,
  deleteSharedModel,
  deleteSharedProvider,
  testSharedProvider,
  updateSharedKey,
  updateSharedModel,
  updateSharedProvider,
} from '../../services/adminApi';
import type {
  SharedKeyResponse,
  SharedModelResponse,
  SharedProviderResponse,
  SharedProviderTestResponse,
} from '../../types/api';
import { normalizeApiError } from '../../utils/errorMessages';
import { inferModelCapabilities } from '../../utils/modelCapabilities';
import { DiscoverModelsModal } from './DiscoverModelsModal';
import { ProviderModal } from './ProviderModal';

export interface SharedProvidersTabProps {
  providers: SharedProviderResponse[];
  onRefresh: () => Promise<void>;
}

export type ModelEffectiveStatusTone = 'success' | 'warning' | 'default';

export interface ModelEffectiveStatus {
  label: string;
  tone: ModelEffectiveStatusTone;
}

/**
 * Turunan gerbang eksekusi chat: provider aktif, model aktif, mendukung teks,
 * dan ada kunci aktif yang tidak cooldown. Sama dengan syarat rencana Auto,
 * supaya status tidak bilang siap padahal rotasi tidak punya kandidat.
 */
export function getModelEffectiveStatus(
  provider: Pick<SharedProviderResponse, 'is_enabled' | 'keys'>,
  model: Pick<SharedModelResponse, 'is_enabled' | 'is_user_selectable' | 'supports_text'>
): ModelEffectiveStatus {
  if (!provider.is_enabled) return { label: 'Tidak dipakai: provider nonaktif', tone: 'default' };
  if (!model.is_enabled) return { label: 'Tidak dipakai: model nonaktif', tone: 'default' };
  if (!model.supports_text)
    return { label: 'Tidak dipakai: teks tidak didukung', tone: 'default' };
  const enabledKeys = provider.keys.filter((k) => k.is_enabled);
  if (enabledKeys.length === 0)
    return { label: 'Tidak dipakai: tidak ada kunci aktif', tone: 'default' };
  if (!enabledKeys.some((k) => !k.is_in_cooldown))
    return { label: 'Tidak dipakai: kunci sedang cooldown', tone: 'warning' };
  if (!model.is_user_selectable) return { label: 'Hanya rotasi Auto', tone: 'warning' };
  return { label: 'Siap dipilih user', tone: 'success' };
}

type ProviderStatusFilter = 'ALL' | 'ACTIVE' | 'INACTIVE' | 'READY';

const PROVIDER_STATUS_OPTIONS: Array<{ key: ProviderStatusFilter; label: string }> = [
  { key: 'ALL', label: 'Semua status' },
  { key: 'ACTIVE', label: 'Aktif' },
  { key: 'INACTIVE', label: 'Nonaktif' },
  { key: 'READY', label: 'Siap dipilih user' },
];

const modelMatchesSearch = (model: SharedModelResponse, query: string) =>
  model.display_name.toLowerCase().includes(query) ||
  model.model_name.toLowerCase().includes(query);

const providerFieldsMatchSearch = (provider: SharedProviderResponse, query: string) =>
  provider.name.toLowerCase().includes(query) ||
  provider.protocol.toLowerCase().includes(query) ||
  (provider.base_url ?? '').toLowerCase().includes(query);

const providerMatchesStatus = (provider: SharedProviderResponse, filter: ProviderStatusFilter) => {
  if (filter === 'ACTIVE') return provider.is_enabled;
  if (filter === 'INACTIVE') return !provider.is_enabled;
  if (filter === 'READY')
    return provider.models.some((m) => getModelEffectiveStatus(provider, m).tone === 'success');
  return true;
};

interface ProviderKeysPanelProps {
  provider: SharedProviderResponse;
  busyId: string | null;
  onBusyChange: (id: string | null) => void;
  onError: (msg: string | null) => void;
  onRefresh: () => Promise<void>;
}

const ProviderKeysPanel: React.FC<ProviderKeysPanelProps> = ({
  provider,
  busyId,
  onBusyChange,
  onError,
  onRefresh,
}) => {
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const handleAddKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKey.trim()) return;
    try {
      onBusyChange(`add-key-${provider.id}`);
      onError(null);
      await addSharedKey(provider.id, {
        label: label.trim() || 'API Key',
        api_key: apiKey.trim(),
        is_enabled: true,
      });
      setLabel('');
      setApiKey('');
      await onRefresh();
    } catch (err) {
      onError(normalizeApiError(err, 'Kunci API gagal ditambahkan. Periksa kembali isian Anda.'));
    } finally {
      onBusyChange(null);
    }
  };

  const handleToggleKey = async (key: SharedKeyResponse) => {
    try {
      onBusyChange(key.id);
      onError(null);
      await updateSharedKey(key.id, { is_enabled: !key.is_enabled });
      await onRefresh();
    } catch (err) {
      onError(normalizeApiError(err, 'Status kunci API gagal diperbarui.'));
    } finally {
      onBusyChange(null);
    }
  };

  const handleResetCooldown = async (key: SharedKeyResponse) => {
    try {
      onBusyChange(`cd-${key.id}`);
      onError(null);
      await updateSharedKey(key.id, { reset_cooldown: true });
      await onRefresh();
    } catch (err) {
      onError(normalizeApiError(err, 'Cooldown kunci API gagal direset.'));
    } finally {
      onBusyChange(null);
    }
  };

  const handleDeleteKey = async (keyId: string) => {
    try {
      onBusyChange(`del-${keyId}`);
      onError(null);
      await deleteSharedKey(keyId);
      setConfirmDeleteId(null);
      await onRefresh();
    } catch (err) {
      onError(normalizeApiError(err, 'Kunci API gagal dihapus.'));
    } finally {
      onBusyChange(null);
    }
  };

  return (
    <div className="space-y-3 pt-3 border-t border-slate-200/80 dark:border-zinc-800/80">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-extrabold text-slate-800 dark:text-zinc-200 flex items-center gap-1.5">
          <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>Kunci API Provider ({provider.keys.length})</span>
        </h4>
      </div>

      {provider.keys.length === 0 ? (
        <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
          Belum ada kunci API tersimpan pada provider ini.
        </p>
      ) : (
        <div className="space-y-2">
          {provider.keys.map((k) => {
            const isConfirming = confirmDeleteId === k.id;
            return (
              <div
                key={k.id}
                className="p-3 rounded-2xl bg-slate-50/90 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 flex flex-col gap-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="text-xs font-extrabold text-slate-900 dark:text-white">{k.label}</span>
                    <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded-lg bg-white dark:bg-[#0c0c0e] text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-zinc-800">
                      {k.key_hint}
                    </span>
                    {!k.is_enabled ? (
                      <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300">
                        Nonaktif
                      </span>
                    ) : k.is_in_cooldown ? (
                      <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                        Cooldown ({k.cooldown_remaining_seconds} dtk)
                      </span>
                    ) : (
                      <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                        Sehat
                      </span>
                    )}
                    <span className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium tabular-nums">
                      Gagal: {k.failure_count}
                    </span>
                    {k.last_error && (
                      <span className="text-[11px] text-rose-700 dark:text-rose-300 font-medium truncate max-w-[220px]">
                        {k.last_error}
                      </span>
                    )}
                  </div>

                  {!isConfirming && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="flat"
                        isDisabled={busyId === k.id}
                        onPress={() => void handleToggleKey(k)}
                        className="min-h-[38px] px-3 rounded-xl text-[11px] font-extrabold"
                      >
                        {k.is_enabled ? 'Nonaktifkan' : 'Aktifkan'}
                      </Button>
                      {(k.is_in_cooldown || k.failure_count > 0) && (
                        <button
                          type="button"
                          disabled={busyId === `cd-${k.id}`}
                          onClick={() => void handleResetCooldown(k)}
                          className="min-h-[38px] px-3 py-1 rounded-xl text-[11px] font-extrabold border border-amber-500/40 bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 hover:bg-amber-100 inline-flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Reset Cooldown
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Hapus kunci ${k.label}`}
                        onClick={() => setConfirmDeleteId(k.id)}
                        className="min-h-[38px] px-3 py-1 rounded-xl text-[11px] font-extrabold border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 hover:bg-rose-100"
                      >
                        Hapus
                      </button>
                    </div>
                  )}
                </div>

                {isConfirming && (
                  <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-rose-700 dark:text-rose-300">
                      Hapus kunci &quot;{k.label}&quot; ({k.key_hint})? Kunci ini akan langsung berhenti dipakai oleh rotasi otomatis.
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[38px] px-3 rounded-xl font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-200/60 dark:hover:bg-zinc-800"
                      >
                        Batal
                      </button>
                      <button
                        type="button"
                        disabled={busyId === `del-${k.id}`}
                        onClick={() => void handleDeleteKey(k.id)}
                        className="min-h-[38px] px-3 rounded-xl font-extrabold bg-rose-600 hover:bg-rose-500 text-white"
                      >
                        Konfirmasi Hapus Kunci
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <form onSubmit={(e) => void handleAddKey(e)} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
        <div className="sm:col-span-3">
          <label
            htmlFor={`key-label-${provider.id}`}
            className="block text-[11px] font-extrabold text-slate-700 dark:text-zinc-300 mb-1"
          >
            Label Kunci Baru
          </label>
          <input
            id={`key-label-${provider.id}`}
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Contoh: Kunci Utama"
            className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 min-h-[38px] outline-none"
          />
        </div>
        <div className="sm:col-span-6">
          <label
            htmlFor={`key-value-${provider.id}`}
            className="block text-[11px] font-extrabold text-slate-700 dark:text-zinc-300 mb-1"
          >
            Nilai Kunci API Baru
          </label>
          <div className="relative">
            <input
              id={`key-value-${provider.id}`}
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Masukkan kunci API (disimpan terenkripsi)"
              className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl px-3 pr-10 py-2 text-xs text-slate-900 dark:text-zinc-100 min-h-[38px] outline-none"
            />
            <button
              type="button"
              onClick={() => setShowKey((prev) => !prev)}
              aria-label={showKey ? 'Sembunyikan kunci' : 'Tampilkan kunci'}
              className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[38px] min-h-[38px] inline-flex items-center justify-center text-slate-600 dark:text-zinc-400"
            >
              {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
        <div className="sm:col-span-3">
          <Button
            type="submit"
            size="sm"
            isDisabled={!apiKey.trim() || busyId === `add-key-${provider.id}`}
            className="w-full min-h-[38px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
          >
            <Plus className="w-3.5 h-3.5" />
            Tambah Kunci
          </Button>
        </div>
      </form>
    </div>
  );
};

interface ProviderModelsPanelProps {
  provider: SharedProviderResponse;
  /** Query pencarian yang mengenai nama model; kosong bila pencarian mengenai provider. */
  modelSearchQuery?: string;
  busyId: string | null;
  onBusyChange: (id: string | null) => void;
  onError: (msg: string | null) => void;
  onRefresh: () => Promise<void>;
}

type ModelCategoryFilter = 'ALL' | 'TEXT' | 'VISION' | 'AUDIO';
type ModelFlagField =
  | 'is_enabled'
  | 'is_user_selectable'
  | 'supports_text'
  | 'supports_vision'
  | 'supports_audio';

const MODEL_CAP_BUTTONS: Array<{
  field: 'supports_text' | 'supports_vision' | 'supports_audio';
  label: string;
  activeClass: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  {
    field: 'supports_text',
    label: 'Teks',
    activeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40',
    Icon: FileText,
  },
  {
    field: 'supports_vision',
    label: 'Visi',
    activeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40',
    Icon: Eye,
  },
  {
    field: 'supports_audio',
    label: 'Suara',
    activeClass: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40',
    Icon: Mic,
  },
];

const ProviderModelsPanel: React.FC<ProviderModelsPanelProps> = ({
  provider,
  modelSearchQuery = '',
  busyId,
  onBusyChange,
  onError,
  onRefresh,
}) => {
  const [modelName, setModelName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [priority, setPriority] = useState('100');
  const [supportsText, setSupportsText] = useState(true);
  const [supportsVision, setSupportsVision] = useState(false);
  const [supportsAudio, setSupportsAudio] = useState(false);
  const [hasManualCapEdit, setHasManualCapEdit] = useState(false);
  const [isUserSelectable, setIsUserSelectable] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<ModelCategoryFilter>('ALL');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const handleModelNameChange = (value: string) => {
    setModelName(value);
    if (!hasManualCapEdit) {
      const inferred = inferModelCapabilities(value);
      setSupportsText(inferred.supports_text);
      setSupportsVision(inferred.supports_vision);
      setSupportsAudio(inferred.supports_audio);
    }
  };

  const handleAddModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modelName.trim() || !displayName.trim()) return;
    const parsedPriority = Number(priority);
    if (!Number.isInteger(parsedPriority) || parsedPriority < 1 || parsedPriority > 10000) {
      onError('Prioritas model harus berupa bilangan bulat antara 1 dan 10.000.');
      return;
    }
    try {
      onBusyChange(`add-model-${provider.id}`);
      onError(null);
      await addSharedModel(provider.id, {
        model_name: modelName.trim(),
        display_name: displayName.trim(),
        supports_text: supportsText,
        supports_vision: supportsVision,
        supports_audio: supportsAudio,
        priority: parsedPriority,
        is_enabled: true,
        is_user_selectable: isUserSelectable,
      });
      setModelName('');
      setDisplayName('');
      setPriority('100');
      setSupportsText(true);
      setSupportsVision(false);
      setSupportsAudio(false);
      setHasManualCapEdit(false);
      setIsUserSelectable(true);
      await onRefresh();
    } catch (err) {
      onError(normalizeApiError(err, 'Model AI gagal ditambahkan.'));
    } finally {
      onBusyChange(null);
    }
  };

  const handleToggleModelFlag = async (
    model: SharedModelResponse,
    field: ModelFlagField,
    value: boolean = !model[field]
  ) => {
    try {
      onBusyChange(model.id);
      onError(null);
      await updateSharedModel(model.id, { [field]: value });
      await onRefresh();
    } catch (err) {
      onError(normalizeApiError(err, 'Pengaturan model gagal diperbarui.'));
    } finally {
      onBusyChange(null);
    }
  };

  const handleDeleteModel = async (modelId: string) => {
    try {
      onBusyChange(`del-model-${modelId}`);
      onError(null);
      await deleteSharedModel(modelId);
      setConfirmDeleteId(null);
      await onRefresh();
    } catch (err) {
      onError(normalizeApiError(err, 'Model gagal dihapus.'));
    } finally {
      onBusyChange(null);
    }
  };

  const categoryCounts: Record<ModelCategoryFilter, number> = {
    ALL: provider.models.length,
    TEXT: provider.models.filter((m) => m.supports_text).length,
    VISION: provider.models.filter((m) => m.supports_vision).length,
    AUDIO: provider.models.filter((m) => m.supports_audio).length,
  };

  const filteredModels = provider.models.filter((m) => {
    if (modelSearchQuery && !modelMatchesSearch(m, modelSearchQuery)) return false;
    if (categoryFilter === 'TEXT') return m.supports_text;
    if (categoryFilter === 'VISION') return m.supports_vision;
    if (categoryFilter === 'AUDIO') return m.supports_audio;
    return true;
  });

  return (
    <div className="space-y-3 pt-3 border-t border-slate-200/80 dark:border-zinc-800/80">
      <h4 className="text-xs font-extrabold text-slate-800 dark:text-zinc-200 flex items-center gap-1.5">
        <Cpu className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
        <span>Daftar Model ({provider.models.length})</span>
      </h4>

      {provider.models.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {([
            { key: 'ALL', label: 'Semua' },
            { key: 'TEXT', label: 'Teks' },
            { key: 'VISION', label: 'Visi' },
            { key: 'AUDIO', label: 'Suara' },
          ] as Array<{ key: ModelCategoryFilter; label: string }>).map((chip) => {
            const active = categoryFilter === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                aria-pressed={active}
                onClick={() => setCategoryFilter(chip.key)}
                className={`min-h-[38px] px-3 py-1 rounded-xl text-[11px] font-extrabold border transition-colors ${
                  active
                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                    : 'bg-white dark:bg-[#0c0c0e] text-slate-600 dark:text-zinc-300 border-slate-300 dark:border-zinc-700 hover:bg-slate-100 dark:hover:bg-zinc-800'
                }`}
              >
                {chip.label} ({categoryCounts[chip.key]})
              </button>
            );
          })}
        </div>
      )}

      {provider.models.length === 0 ? (
        <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
          Belum ada model terdaftar pada provider ini.
        </p>
      ) : filteredModels.length === 0 ? (
        <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
          Tidak ada model yang sesuai dengan filter kategori{modelSearchQuery ? ' dan pencarian' : ''} ini.
        </p>
      ) : (
        <div className="space-y-2">
          {filteredModels.map((m) => {
            const isConfirming = confirmDeleteId === m.id;
            return (
              <div
                key={m.id}
                data-testid={`shared-model-row-${m.id}`}
                className="p-3 rounded-2xl bg-slate-50/90 dark:bg-zinc-900/60 border border-slate-200/80 dark:border-zinc-800/80 flex flex-col gap-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="text-xs font-extrabold text-slate-900 dark:text-white">{m.display_name}</span>
                    <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-lg bg-white dark:bg-[#0c0c0e] text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-zinc-800">
                      {m.model_name}
                    </span>
                    <span className="text-[11px] text-slate-600 dark:text-zinc-400 font-bold tabular-nums">
                      Prioritas {m.priority}
                    </span>
                    <Chip
                      size="sm"
                      variant="flat"
                      color={getModelEffectiveStatus(provider, m).tone}
                      className="text-[11px] font-extrabold"
                    >
                      {getModelEffectiveStatus(provider, m).label}
                    </Chip>
                  </div>

                  {!isConfirming && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {MODEL_CAP_BUTTONS.map(({ field, label, activeClass, Icon }) => {
                        const active = m[field];
                        return (
                          <button
                            key={field}
                            type="button"
                            aria-pressed={active}
                            disabled={busyId === m.id}
                            onClick={() => void handleToggleModelFlag(m, field)}
                            className={`min-h-[38px] px-2.5 py-1 rounded-xl text-[11px] font-extrabold border inline-flex items-center gap-1 transition-colors ${
                              active
                                ? activeClass
                                : 'bg-white dark:bg-[#0c0c0e] text-slate-600 dark:text-zinc-400 border-slate-300 dark:border-zinc-700'
                            }`}
                          >
                            <Icon className="w-3 h-3" />
                            <span>{label}</span>
                          </button>
                        );
                      })}
                      <Switch
                        size="sm"
                        color="success"
                        isSelected={m.is_enabled}
                        isDisabled={busyId === m.id}
                        aria-label={`${m.is_enabled ? 'Nonaktifkan' : 'Aktifkan'} model ${m.display_name}`}
                        onValueChange={(value) => void handleToggleModelFlag(m, 'is_enabled', value)}
                        className="min-h-[38px]" classNames={{ label: 'text-[11px] font-extrabold text-slate-700 dark:text-zinc-200' }}
                      >
                        {m.is_enabled ? 'Nonaktifkan model' : 'Aktifkan model'}
                      </Switch>
                      <Switch
                        size="sm"
                        color="success"
                        isSelected={m.is_user_selectable}
                        isDisabled={busyId === m.id}
                        aria-label={`Bisa dipilih user: ${m.display_name}`}
                        onValueChange={(value) =>
                          void handleToggleModelFlag(m, 'is_user_selectable', value)
                        }
                        className="min-h-[38px]" classNames={{ label: 'text-[11px] font-extrabold text-slate-700 dark:text-zinc-200' }}
                      >
                        Bisa dipilih user
                      </Switch>
                      <button
                        type="button"
                        aria-label={`Hapus model ${m.display_name}`}
                        onClick={() => setConfirmDeleteId(m.id)}
                        className="min-h-[38px] px-3 py-1 rounded-xl text-[11px] font-extrabold border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300"
                      >
                        Hapus
                      </button>
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium">
                  Bila &quot;Bisa dipilih user&quot; mati, model hanya ikut rotasi Auto dan tidak
                  muncul di pemilih model chat.
                </p>

                {isConfirming && (
                  <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-rose-700 dark:text-rose-300">
                      Hapus model &quot;{m.display_name}&quot;? Pengguna yang memilih model ini akan otomatis dikembalikan ke Auto (Rotasi Otomatis).
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[38px] px-3 rounded-xl font-bold text-slate-700 dark:text-zinc-300"
                      >
                        Batal
                      </button>
                      <button
                        type="button"
                        disabled={busyId === `del-model-${m.id}`}
                        onClick={() => void handleDeleteModel(m.id)}
                        className="min-h-[38px] px-3 rounded-xl font-extrabold bg-rose-600 hover:bg-rose-500 text-white"
                      >
                        Konfirmasi Hapus Model
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <form noValidate onSubmit={(e) => void handleAddModel(e)} className="space-y-2 pt-1">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
          <div className="sm:col-span-4">
            <label
              htmlFor={`model-code-${provider.id}`}
              className="block text-[11px] font-extrabold text-slate-700 dark:text-zinc-300 mb-1"
            >
              Kode Model
            </label>
            <input
              id={`model-code-${provider.id}`}
              type="text"
              value={modelName}
              onChange={(e) => handleModelNameChange(e.target.value)}
              placeholder="gemini-2.5-flash"
              className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 min-h-[38px] outline-none"
            />
          </div>
          <div className="sm:col-span-4">
            <label
              htmlFor={`model-display-${provider.id}`}
              className="block text-[11px] font-extrabold text-slate-700 dark:text-zinc-300 mb-1"
            >
              Nama Tampilan Model
            </label>
            <input
              id={`model-display-${provider.id}`}
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Gemini 2.5 Flash"
              className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-zinc-100 min-h-[38px] outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label
              htmlFor={`model-priority-${provider.id}`}
              className="block text-[11px] font-extrabold text-slate-700 dark:text-zinc-300 mb-1"
            >
              Prioritas
            </label>
            <input
              id={`model-priority-${provider.id}`}
              type="number"
              min={1}
              max={10000}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 dark:text-zinc-100 min-h-[38px] outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <Button
              type="submit"
              size="sm"
              isDisabled={!modelName.trim() || !displayName.trim() || busyId === `add-model-${provider.id}`}
              className="w-full min-h-[38px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
            >
              <Plus className="w-3.5 h-3.5" />
              Tambah Model
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-700 dark:text-zinc-300">
          {[
            {
              label: 'Teks',
              checked: supportsText,
              onToggle: () => {
                setHasManualCapEdit(true);
                setSupportsText((v) => !v);
              },
            },
            {
              label: 'Visi',
              checked: supportsVision,
              onToggle: () => {
                setHasManualCapEdit(true);
                setSupportsVision((v) => !v);
              },
            },
            {
              label: 'Suara',
              checked: supportsAudio,
              onToggle: () => {
                setHasManualCapEdit(true);
                setSupportsAudio((v) => !v);
              },
            },
          ].map((cap) => (
            <button
              key={cap.label}
              type="button"
              aria-pressed={cap.checked}
              onClick={cap.onToggle}
              className={`min-h-[38px] px-3 py-1 rounded-xl border transition-colors ${
                cap.checked
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                  : 'bg-white dark:bg-[#0c0c0e] border-slate-300 dark:border-zinc-700 text-slate-600 dark:text-zinc-400'
              }`}
            >
              {cap.label}
            </button>
          ))}
          <Switch
            size="sm"
            color="success"
            isSelected={isUserSelectable}
            aria-label="Model baru bisa dipilih user"
            onValueChange={setIsUserSelectable}
            className="min-h-[38px]" classNames={{ label: 'text-[11px] font-extrabold text-slate-700 dark:text-zinc-200' }}
          >
            Model baru bisa dipilih user
          </Switch>
        </div>
        <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium">
          Model baru langsung aktif. Bila &quot;Bisa dipilih user&quot; mati, model hanya ikut
          rotasi Auto dan tidak muncul di pemilih model chat.
        </p>
      </form>
    </div>
  );
};

export const SharedProvidersTab: React.FC<SharedProvidersTabProps> = ({
  providers,
  onRefresh,
}) => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<SharedProviderResponse | null>(null);
  const [discoverProvider, setDiscoverProvider] = useState<SharedProviderResponse | null>(null);
  const [confirmDeleteProviderId, setConfirmDeleteProviderId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, SharedProviderTestResponse>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProviderStatusFilter>('ALL');
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(new Set());

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isFilterActive = normalizedQuery !== '' || statusFilter !== 'ALL';
  const filteredProviders = providers.filter(
    (provider) =>
      providerMatchesStatus(provider, statusFilter) &&
      (normalizedQuery === '' ||
        providerFieldsMatchSearch(provider, normalizedQuery) ||
        provider.models.some((m) => modelMatchesSearch(m, normalizedQuery)))
  );

  const toggleExpanded = (providerId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(providerId)) next.delete(providerId);
      else next.add(providerId);
      return next;
    });
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    const query = value.trim().toLowerCase();
    if (!query) return;
    // Model yang ditemukan pencarian tidak boleh tersembunyi di detail tertutup.
    setExpandedIds((prev) => {
      const next = new Set(prev);
      providers.forEach((provider) => {
        if (provider.models.some((m) => modelMatchesSearch(m, query))) next.add(provider.id);
      });
      return next;
    });
  };

  const resetFilter = () => {
    setSearchQuery('');
    setStatusFilter('ALL');
  };

  const handleTestProvider = async (providerId: string) => {
    try {
      setBusyId(`test-${providerId}`);
      setErrorMsg(null);
      const res = await testSharedProvider(providerId, {});
      setTestResults((prev) => ({ ...prev, [providerId]: res }));
    } catch (err) {
      setErrorMsg(normalizeApiError(err, 'Pengujian koneksi provider gagal dilakukan.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleProvider = async (provider: SharedProviderResponse, value: boolean) => {
    try {
      setBusyId(`toggle-prov-${provider.id}`);
      setErrorMsg(null);
      await updateSharedProvider(provider.id, { is_enabled: value });
      await onRefresh();
    } catch (err) {
      setErrorMsg(normalizeApiError(err, 'Status provider gagal diperbarui.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteProvider = async (providerId: string) => {
    try {
      setBusyId(`del-prov-${providerId}`);
      setErrorMsg(null);
      await deleteSharedProvider(providerId);
      setConfirmDeleteProviderId(null);
      await onRefresh();
    } catch (err) {
      setErrorMsg(normalizeApiError(err, 'Provider gagal dihapus.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
            Provider &amp; Model Shared Platform
          </h2>
          <p className="text-xs text-slate-600 dark:text-zinc-400">
            Atur urutan failover provider, rotasi banyak kunci API terenkripsi, dan model yang tersedia untuk pengguna Anda.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="flat"
            onPress={() => void onRefresh()}
            className="min-h-[40px] px-3.5 rounded-xl bg-slate-100 dark:bg-zinc-900 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-800 text-xs font-extrabold"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Muat Ulang
          </Button>
          <Button
            type="button"
            onPress={() => {
              setEditingProvider(null);
              setIsModalOpen(true);
            }}
            className="min-h-[40px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-sm"
          >
            <Plus className="w-4 h-4" />
            Tambah Provider
          </Button>
        </div>
      </div>

      {providers.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <Input
            label="Cari provider atau model"
            labelPlacement="outside"
            placeholder="Cari nama provider atau model"
            value={searchQuery}
            onValueChange={handleSearchChange}
            onClear={() => handleSearchChange('')}
            isClearable
            startContent={<Search className="w-4 h-4 text-slate-500 dark:text-zinc-400 shrink-0" />}
            className="flex-1"
            classNames={{
              label: 'text-[11px] font-extrabold text-slate-700 dark:text-zinc-300',
              inputWrapper:
                'min-h-[40px] bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl shadow-none',
              input:
                'text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-500 dark:placeholder:text-zinc-400',
            }}
          />
          <Select
            label="Filter status"
            labelPlacement="outside"
            selectedKeys={[statusFilter]}
            disallowEmptySelection
            onSelectionChange={(keys) => {
              const selected = Array.from(keys)[0] as ProviderStatusFilter | undefined;
              if (selected) setStatusFilter(selected);
            }}
            className="w-full sm:w-[220px]"
            classNames={{
              label: 'text-[11px] font-extrabold text-slate-700 dark:text-zinc-300',
              trigger:
                'min-h-[40px] bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl shadow-none',
              value: 'text-xs font-bold text-slate-900 dark:text-white',
            }}
          >
            {PROVIDER_STATUS_OPTIONS.map((option) => (
              <SelectItem key={option.key} textValue={option.label}>
                {option.label}
              </SelectItem>
            ))}
          </Select>
        </div>
      )}

      {isFilterActive && providers.length > 0 && (
        <p aria-live="polite" className="text-xs font-semibold text-slate-600 dark:text-zinc-400">
          Menampilkan {filteredProviders.length} dari {providers.length} provider.
        </p>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {providers.length === 0 ? (
        <div className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-8 text-center space-y-3">
          <p className="text-sm font-extrabold text-slate-900 dark:text-white">
            Belum ada Shared Provider terdaftar di database
          </p>
          <p className="text-xs text-slate-600 dark:text-zinc-400 max-w-lg mx-auto">
            Saat daftar ini kosong, sistem tetap memakai kunci bawaan environment secara otomatis. Tambahkan provider baru untuk mengaktifkan rotasi multi-provider dan multi-key.
          </p>
        </div>
      ) : filteredProviders.length === 0 ? (
        <div className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-8 text-center space-y-3">
          <p className="text-sm font-extrabold text-slate-900 dark:text-white">
            Tidak ada provider yang cocok dengan pencarian dan filter Anda
          </p>
          <p className="text-xs text-slate-600 dark:text-zinc-400 max-w-lg mx-auto">
            Periksa kembali kata kunci pencarian Anda, atau reset filter untuk melihat seluruh
            provider yang terdaftar.
          </p>
          <Button
            type="button"
            variant="flat"
            onPress={resetFilter}
            className="min-h-[40px] px-4 rounded-xl bg-slate-100 dark:bg-zinc-900 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-800 text-xs font-extrabold"
          >
            Reset filter
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredProviders.map((provider) => {
            const testResult = testResults[provider.id];
            const isConfirmingDelete = confirmDeleteProviderId === provider.id;
            const isExpanded = expandedIds.has(provider.id);

            return (
              <section
                key={provider.id}
                className="bg-white/80 dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] p-5 sm:p-6 space-y-4 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                        {provider.name}
                      </h3>
                      <span className="text-[11px] font-mono font-extrabold px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-zinc-900 text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-zinc-800">
                        {provider.protocol}
                      </span>
                      <Chip
                        size="sm"
                        variant="flat"
                        color={provider.is_enabled ? 'success' : 'default'}
                        className="text-[11px] font-extrabold"
                      >
                        {provider.is_enabled ? 'Aktif' : 'Nonaktif'}
                      </Chip>
                      <span className="text-xs font-bold text-slate-600 dark:text-zinc-400 tabular-nums">
                        Prioritas {provider.priority}
                      </span>
                      <span className="text-xs font-bold text-slate-600 dark:text-zinc-400 tabular-nums">
                        {provider.models.length} model · {provider.keys.length} kunci
                      </span>
                    </div>
                    {provider.base_url && (
                      <p className="text-xs font-mono text-slate-600 dark:text-zinc-400 break-all">
                        {provider.base_url}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="flat"
                      aria-expanded={isExpanded}
                      aria-controls={`provider-detail-${provider.id}`}
                      aria-label={`${isExpanded ? 'Tutup' : 'Buka'} detail provider ${provider.name}`}
                      onPress={() => toggleExpanded(provider.id)}
                      className="min-h-[38px] px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-800 text-xs font-extrabold"
                    >
                      <span>Detail</span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
                      />
                    </Button>
                    <Switch
                      size="sm"
                      color="success"
                      isSelected={provider.is_enabled}
                      isDisabled={busyId === `toggle-prov-${provider.id}`}
                      aria-label={`${provider.is_enabled ? 'Nonaktifkan' : 'Aktifkan'} provider ${provider.name}`}
                      onValueChange={(value) => void handleToggleProvider(provider, value)}
                      className="min-h-[38px]" classNames={{ label: 'text-xs font-extrabold text-slate-700 dark:text-zinc-200' }}
                    >
                      {`${provider.is_enabled ? 'Nonaktifkan' : 'Aktifkan'} provider ${provider.name}`}
                    </Switch>
                    <button
                      type="button"
                      onClick={() => setDiscoverProvider(provider)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 border border-emerald-600/30 text-xs font-extrabold inline-flex items-center gap-1.5"
                    >
                      <Radar className="w-3.5 h-3.5" />
                      <span>Lacak Model</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId === `test-${provider.id}`}
                      onClick={() => void handleTestProvider(provider.id)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-teal-600/10 hover:bg-teal-600/20 text-teal-800 dark:text-teal-300 border border-teal-600/30 text-xs font-extrabold inline-flex items-center gap-1.5"
                    >
                      {busyId === `test-${provider.id}` ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Activity className="w-3.5 h-3.5" />
                      )}
                      <span>Uji Koneksi</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingProvider(provider);
                        setIsModalOpen(true);
                      }}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-800 text-xs font-extrabold inline-flex items-center gap-1.5"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Ubah</span>
                    </button>
                    {!isConfirmingDelete && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteProviderId(provider.id)}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 text-xs font-extrabold inline-flex items-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Hapus</span>
                      </button>
                    )}
                  </div>
                </div>

                {testResult && (
                  <div
                    role="status"
                    className={`p-3 rounded-2xl border text-xs font-semibold flex items-center gap-2 ${
                      testResult.valid
                        ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-50 dark:bg-rose-500/15 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {testResult.valid ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    )}
                    <span>{testResult.message}</span>
                  </div>
                )}

                {isConfirmingDelete && (
                  <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-rose-700 dark:text-rose-300">
                      Hapus provider &quot;{provider.name}&quot;? Seluruh kunci API dan model di dalamnya akan terhapus, dan pengguna yang memilih model ini akan kembali ke Auto (Rotasi Otomatis).
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteProviderId(null)}
                        className="min-h-[38px] px-3 rounded-xl font-bold text-slate-700 dark:text-zinc-300"
                      >
                        Batal
                      </button>
                      <button
                        type="button"
                        disabled={busyId === `del-prov-${provider.id}`}
                        onClick={() => void handleDeleteProvider(provider.id)}
                        className="min-h-[38px] px-3.5 rounded-xl font-extrabold bg-rose-600 hover:bg-rose-500 text-white"
                      >
                        Hapus Provider
                      </button>
                    </div>
                  </div>
                )}

                {isExpanded && (
                  <div id={`provider-detail-${provider.id}`} className="space-y-4">
                    <ProviderKeysPanel
                      provider={provider}
                      busyId={busyId}
                      onBusyChange={setBusyId}
                      onError={setErrorMsg}
                      onRefresh={onRefresh}
                    />

                    <ProviderModelsPanel
                      provider={provider}
                      modelSearchQuery={
                        normalizedQuery && !providerFieldsMatchSearch(provider, normalizedQuery)
                          ? normalizedQuery
                          : ''
                      }
                      busyId={busyId}
                      onBusyChange={setBusyId}
                      onError={setErrorMsg}
                      onRefresh={onRefresh}
                    />
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      <ProviderModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        provider={editingProvider}
        onSaved={() => {
          void onRefresh();
        }}
      />

      <DiscoverModelsModal
        isOpen={Boolean(discoverProvider)}
        onClose={() => setDiscoverProvider(null)}
        provider={discoverProvider}
        onImported={() => onRefresh()}
      />
    </div>
  );
};
