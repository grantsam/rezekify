import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from '@heroui/react';
import {
  AlertCircle,
  CheckSquare,
  Eye,
  FileText,
  Loader2,
  Mic,
  Radar,
  RefreshCw,
  Search,
} from 'lucide-react';
import { batchAddSharedModels, discoverProviderModels } from '../../services/adminApi';
import type {
  DiscoveredModelItem,
  SharedModelCreateRequest,
  SharedProviderResponse,
} from '../../types/api';
import { normalizeApiError } from '../../utils/errorMessages';
import { APP_MODAL_PROPS, mergeModalClassNames } from '../../utils/modal';

export interface DiscoverModelsModalProps {
  isOpen: boolean;
  onClose: () => void;
  provider: SharedProviderResponse | null;
  onImported: () => void | Promise<void>;
}

type DiscoverFilter = 'FREE' | 'ALL' | 'VISION' | 'AUDIO';
type CapabilityField = 'supports_text' | 'supports_vision' | 'supports_audio';

const FILTER_OPTIONS: Array<{ key: DiscoverFilter; label: string }> = [
  { key: 'FREE', label: 'Gratis' },
  { key: 'ALL', label: 'Semua' },
  { key: 'VISION', label: 'Visi' },
  { key: 'AUDIO', label: 'Suara' },
];

function formatContextLength(contextLength?: number | null): string | null {
  if (!contextLength || contextLength <= 0) return null;
  if (contextLength >= 1000) {
    return `${Math.round(contextLength / 1000)}k`;
  }
  return String(contextLength);
}

function matchesDiscoverFilter(item: DiscoveredModelItem, filter: DiscoverFilter): boolean {
  if (filter === 'FREE') return item.is_free === true;
  if (filter === 'VISION') return item.supports_vision;
  if (filter === 'AUDIO') return item.supports_audio;
  return true;
}

interface DiscoverModelRowProps {
  item: DiscoveredModelItem;
  selected: boolean;
  onToggleSelect: (modelName: string) => void;
  onToggleCapability: (modelName: string, field: CapabilityField) => void;
}

const CAPABILITY_STYLES: Record<CapabilityField, { label: string; activeClass: string; Icon: React.FC<{ className?: string }> }> = {
  supports_text: {
    label: 'Teks',
    activeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40',
    Icon: FileText,
  },
  supports_vision: {
    label: 'Visi',
    activeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40',
    Icon: Eye,
  },
  supports_audio: {
    label: 'Suara',
    activeClass: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40',
    Icon: Mic,
  },
};

const DiscoverModelRow: React.FC<DiscoverModelRowProps> = ({
  item,
  selected,
  onToggleSelect,
  onToggleCapability,
}) => {
  const contextText = formatContextLength(item.context_length);

  return (
    <div
      data-testid={`discover-row-${item.model_name}`}
      className={`p-3 rounded-2xl border flex flex-col gap-2.5 transition-colors ${
        item.already_registered
          ? 'bg-slate-100/80 dark:bg-zinc-900/40 border-slate-200 dark:border-zinc-800/70 opacity-85'
          : selected
            ? 'bg-emerald-50/70 dark:bg-emerald-500/10 border-emerald-500/40'
            : 'bg-slate-50/90 dark:bg-zinc-900/60 border-slate-200/80 dark:border-zinc-800/80'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <label className="min-w-[38px] min-h-[38px] inline-flex items-center justify-center shrink-0 cursor-pointer">
            <input
              type="checkbox"
              aria-label={`Pilih model ${item.display_name}`}
              checked={selected}
              disabled={item.already_registered}
              onChange={() => onToggleSelect(item.model_name)}
              className="w-4 h-4 accent-emerald-600 rounded cursor-pointer disabled:cursor-not-allowed"
            />
          </label>

          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-extrabold text-slate-900 dark:text-white break-words">
                {item.display_name}
              </span>
              <span
                className={`text-[10px] font-extrabold px-2 py-0.5 rounded-lg border ${
                  item.is_free === true
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : 'bg-white dark:bg-[#0c0c0e] text-slate-600 dark:text-zinc-300 border-slate-300 dark:border-zinc-700'
                }`}
              >
                {item.free_tier_label}
              </span>
              {contextText && (
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-lg bg-white dark:bg-[#0c0c0e] text-slate-600 dark:text-zinc-300 border border-slate-200 dark:border-zinc-800">
                  {contextText}
                </span>
              )}
              {item.already_registered && (
                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300">
                  Sudah Terdaftar
                </span>
              )}
            </div>
            <p className="text-[11px] font-mono font-semibold text-slate-600 dark:text-zinc-400 break-all">
              {item.model_name}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(['supports_text', 'supports_vision', 'supports_audio'] as CapabilityField[]).map((field) => {
            const { label, activeClass, Icon } = CAPABILITY_STYLES[field];
            const active = item[field];
            return (
              <button
                key={field}
                type="button"
                aria-pressed={active}
                disabled={item.already_registered}
                onClick={() => onToggleCapability(item.model_name, field)}
                className={`min-h-[38px] px-2.5 py-1 rounded-xl text-[11px] font-extrabold border inline-flex items-center gap-1 transition-colors disabled:opacity-60 ${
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
        </div>
      </div>
    </div>
  );
};

const BATCH_CHUNK_SIZE = 50;

export const DiscoverModelsModal: React.FC<DiscoverModelsModalProps> = ({
  isOpen,
  onClose,
  provider,
  onImported,
}) => {
  const [models, setModels] = useState<DiscoveredModelItem[]>([]);
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<DiscoverFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityInput, setPriorityInput] = useState('100');
  const [isLoading, setIsLoading] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const discoverSeqRef = useRef(0);

  const loadDiscoveredModels = useCallback(async (targetProvider: SharedProviderResponse) => {
    const seq = ++discoverSeqRef.current;
    try {
      setIsLoading(true);
      setErrorMsg(null);
      const res = await discoverProviderModels(targetProvider.id);
      if (discoverSeqRef.current !== seq) return;
      setModels(res.models);
      setSelectedNames(new Set());
      setFilter(res.models.some((m) => m.is_free === true) ? 'FREE' : 'ALL');
    } catch (err) {
      if (discoverSeqRef.current !== seq) return;
      setModels([]);
      setErrorMsg(
        normalizeApiError(
          err,
          'Daftar model gagal dilacak dari provider. Periksa URL endpoint dan kunci API Anda lalu coba lagi.'
        )
      );
    } finally {
      if (discoverSeqRef.current === seq) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !provider) {
      discoverSeqRef.current += 1;
      return;
    }
    setSearchQuery('');
    setPriorityInput('100');
    setErrorMsg(null);
    void loadDiscoveredModels(provider);
    return () => {
      discoverSeqRef.current += 1;
    };
  }, [isOpen, provider, loadDiscoveredModels]);

  const filterCounts = useMemo(
    () => ({
      FREE: models.filter((m) => m.is_free === true).length,
      ALL: models.length,
      VISION: models.filter((m) => m.supports_vision).length,
      AUDIO: models.filter((m) => m.supports_audio).length,
    }),
    [models]
  );

  const visibleModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return models.filter((item) => {
      if (!matchesDiscoverFilter(item, filter)) return false;
      if (!q) return true;
      return (
        item.model_name.toLowerCase().includes(q) ||
        item.display_name.toLowerCase().includes(q)
      );
    });
  }, [models, filter, searchQuery]);

  const freeUnregistered = useMemo(
    () => visibleModels.filter((m) => !m.already_registered && m.is_free === true),
    [visibleModels]
  );

  const allUnregistered = useMemo(
    () => visibleModels.filter((m) => !m.already_registered),
    [visibleModels]
  );

  const handleToggleSelect = (modelName: string) => {
    setSelectedNames((prev) => {
      const next = new Set(prev);
      if (next.has(modelName)) {
        next.delete(modelName);
      } else {
        next.add(modelName);
      }
      return next;
    });
  };

  const handleToggleCapability = (modelName: string, field: CapabilityField) => {
    setModels((prev) =>
      prev.map((item) =>
        item.model_name === modelName ? { ...item, [field]: !item[field] } : item
      )
    );
  };

  const handleSelectAllVisible = () => {
    const targets = freeUnregistered.length > 0 ? freeUnregistered : allUnregistered;

    setSelectedNames((prev) => {
      const next = new Set(prev);
      for (const item of targets) {
        next.add(item.model_name);
      }
      return next;
    });
  };

  const handleBatchImport = async () => {
    if (!provider || selectedNames.size === 0) return;
    const parsedPriority = Number(priorityInput);
    if (!Number.isInteger(parsedPriority) || parsedPriority < 1 || parsedPriority > 10000) {
      setErrorMsg('Prioritas model harus berupa bilangan bulat antara 1 dan 10.000.');
      return;
    }

    const payload: SharedModelCreateRequest[] = models
      .filter((item) => selectedNames.has(item.model_name) && !item.already_registered)
      .map((item) => ({
        model_name: item.model_name,
        display_name: item.display_name,
        supports_text: item.supports_text,
        supports_vision: item.supports_vision,
        supports_audio: item.supports_audio,
        priority: parsedPriority,
        is_enabled: true,
        is_user_selectable: true,
      }));

    if (payload.length === 0) return;

    try {
      setIsImporting(true);
      setErrorMsg(null);
      for (let i = 0; i < payload.length; i += BATCH_CHUNK_SIZE) {
        await batchAddSharedModels(provider.id, payload.slice(i, i + BATCH_CHUNK_SIZE));
      }
      await onImported();
      onClose();
    } catch (err) {
      setErrorMsg(
        normalizeApiError(
          err,
          'Model terpilih gagal ditambahkan ke provider. Periksa pilihan Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      {...APP_MODAL_PROPS}
      classNames={mergeModalClassNames({
        base: 'bg-white dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 text-slate-900 dark:text-zinc-100 max-w-3xl rounded-[28px] shadow-2xl',
      })}
    >
      <ModalContent>
        {() => (
          <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
            <ModalHeader>
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <div>
                  <h3 className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-white flex items-center gap-2">
                    <Radar className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>Lacak Model Tersedia{provider ? ` — ${provider.name}` : ''}</span>
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-zinc-400 font-medium mt-0.5">
                    Pilih model yang ingin Anda tambahkan, lalu periksa dukungan Teks, Visi, dan Suara sebelum mengimpor.
                  </p>
                </div>
                {provider && (
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => void loadDiscoveredModels(provider)}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-800 text-xs font-extrabold inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                    <span>Muat Ulang</span>
                  </button>
                )}
              </div>
            </ModalHeader>

            <ModalBody className="space-y-3 pb-5">
              {errorMsg && (
                <div
                  role="alert"
                  className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2 sm:items-end justify-between">
                <div className="flex-1">
                  <label
                    htmlFor="discover-model-search"
                    className="block text-[11px] font-extrabold text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    Cari model
                  </label>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-600 dark:text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="discover-model-search"
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Nama atau kode model..."
                      className="w-full bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 focus:border-emerald-600 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-900 dark:text-zinc-100 min-h-[38px] outline-none"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isLoading || allUnregistered.length === 0}
                  onClick={handleSelectAllVisible}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 border border-emerald-600/30 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>{freeUnregistered.length > 0 ? 'Pilih Semua Gratis' : 'Pilih Semua Tersedia'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {FILTER_OPTIONS.map((opt) => {
                  const active = filter === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setFilter(opt.key)}
                      className={`min-h-[38px] px-3 py-1 rounded-xl text-xs font-extrabold border transition-colors ${
                        active
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                          : 'bg-slate-50 dark:bg-zinc-900 text-slate-600 dark:text-zinc-300 border-slate-200 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      {opt.label} ({filterCounts[opt.key]})
                    </button>
                  );
                })}
              </div>

              {isLoading ? (
                <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs font-semibold text-slate-600 dark:text-zinc-400">
                  <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                  <span>Melacak daftar model aktif dari endpoint provider Anda...</span>
                </div>
              ) : visibleModels.length === 0 ? (
                <div className="py-8 px-4 rounded-2xl border border-dashed border-slate-300 dark:border-zinc-800 text-center text-xs text-slate-600 dark:text-zinc-400 font-medium">
                  Tidak ada model yang cocok dengan filter atau pencarian Anda.
                </div>
              ) : (
                <div className="space-y-2">
                  {visibleModels.map((item) => (
                    <DiscoverModelRow
                      key={item.model_name}
                      item={item}
                      selected={selectedNames.has(item.model_name)}
                      onToggleSelect={handleToggleSelect}
                      onToggleCapability={handleToggleCapability}
                    />
                  ))}
                </div>
              )}
            </ModalBody>

            <ModalFooter className="border-t border-slate-200/80 dark:border-zinc-800/80 items-center justify-between">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="discover-batch-priority"
                  className="text-xs font-extrabold text-slate-700 dark:text-zinc-300"
                >
                  Prioritas
                </label>
                <input
                  id="discover-batch-priority"
                  type="number"
                  min={1}
                  max={10000}
                  value={priorityInput}
                  onChange={(e) => setPriorityInput(e.target.value)}
                  className="w-24 bg-white dark:bg-[#0c0c0e] border border-slate-300 dark:border-zinc-800 rounded-xl px-3 py-1.5 text-xs font-mono font-bold text-slate-900 dark:text-zinc-100 min-h-[38px] outline-none"
                />
              </div>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="light"
                  onPress={onClose}
                  className="min-h-[38px] rounded-xl text-xs font-bold text-slate-600 dark:text-zinc-300"
                >
                  Tutup
                </Button>
                <Button
                  type="button"
                  isDisabled={selectedNames.size === 0 || isImporting || isLoading}
                  onPress={() => void handleBatchImport()}
                  className="min-h-[38px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-sm"
                >
                  {isImporting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    `Tambahkan Model Terpilih (${selectedNames.size})`
                  )}
                </Button>
              </div>
            </ModalFooter>
          </div>
        )}
      </ModalContent>
    </Modal>
  );
};
