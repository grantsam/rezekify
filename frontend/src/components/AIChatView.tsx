import React, { useState, useEffect, useRef, useCallback } from 'react';
import { AlertCircle, X } from 'lucide-react';
import {
  TelemetrySnapshot,
  ChatMessageItem,
  AvailableAIModel,
  AISettingsResponse,
  SharedQuotaStatus,
} from '../types/api';
import * as apiClient from '../services/apiClient';
import { useToast } from '../context/ToastContext';
import { normalizeApiError } from '../utils/errorMessages';
import { ChatTelemetryStrip } from './ChatTelemetryStrip';
import { ChatMessageList } from './ChatMessageList';
import { ChatOmniInput, getModelOptionKey } from './ChatOmniInput';

const DEFAULT_SYSTEM_MODEL: AvailableAIModel = {
  source: 'SYSTEM',
  profile_id: null,
  shared_model_id: null,
  profile_name: 'Model Bawaan Platform',
  model: 'auto',
  label: 'Model Bawaan Platform: Auto (Rotasi Otomatis)',
  capabilities: ['text', 'vision', 'audio'],
};

function normalizeModelOption(opt: AvailableAIModel): AvailableAIModel {
  if (opt.source === 'SYSTEM') {
    const normalizedLabel = opt.label
      ? opt.label.replace(/^Shared Platform/i, 'Model Bawaan Platform')
      : DEFAULT_SYSTEM_MODEL.label;
    return {
      ...opt,
      profile_name: opt.profile_name?.replace(/^Shared Platform/i, 'Model Bawaan Platform') || 'Model Bawaan Platform',
      label: normalizedLabel,
    };
  }
  return opt;
}

function resolveActiveModelState(
  ai?: AISettingsResponse | null,
  fallbackModels: AvailableAIModel[] = [DEFAULT_SYSTEM_MODEL]
): { models: AvailableAIModel[]; activeKey: string; activeLabel: string } {
  const rawModels =
    ai?.available_models && ai.available_models.length > 0
      ? ai.available_models
      : fallbackModels.length > 0
        ? fallbackModels
        : [DEFAULT_SYSTEM_MODEL];
  const models = rawModels.map(normalizeModelOption);

  if (!ai) {
    return {
      models,
      activeKey: getModelOptionKey(DEFAULT_SYSTEM_MODEL),
      activeLabel: DEFAULT_SYSTEM_MODEL.label,
    };
  }

  if (ai.is_custom_ai_enabled && ai.provider === 'CUSTOM') {
    const matched = models.find(
      (opt) =>
        opt.source === 'CUSTOM' &&
        (opt.profile_id ?? null) === (ai.active_profile_id ?? null) &&
        opt.model === ai.model
    );
    if (matched) {
      return { models, activeKey: getModelOptionKey(matched), activeLabel: matched.label };
    }
    const customFallback: AvailableAIModel = {
      source: 'CUSTOM',
      profile_id: ai.active_profile_id ?? null,
      profile_name: 'Kunci API Pribadi',
      model: ai.model || 'model-pribadi',
      label: ai.model || 'Kunci API Pribadi',
    };
    return {
      models,
      activeKey: getModelOptionKey(customFallback),
      activeLabel: customFallback.label,
    };
  }

  if (ai.active_shared_model_id) {
    const sharedMatched = models.find(
      (opt) => opt.source === 'SYSTEM' && opt.shared_model_id === ai.active_shared_model_id
    );
    if (sharedMatched) {
      return { models, activeKey: getModelOptionKey(sharedMatched), activeLabel: sharedMatched.label };
    }
  }

  const targetModel = ai.model || 'auto';
  const systemMatched =
    models.find(
      (opt) =>
        opt.source === 'SYSTEM' &&
        !opt.shared_model_id &&
        (opt.model === targetModel || (targetModel === 'gemini-2.5-flash' && opt.model === 'auto'))
    ) ||
    models.find((opt) => opt.source === 'SYSTEM' && opt.model === targetModel) ||
    models.find((opt) => opt.source === 'SYSTEM' && opt.model === 'auto') ||
    models.find((opt) => opt.source === 'SYSTEM') ||
    DEFAULT_SYSTEM_MODEL;

  return {
    models,
    activeKey: getModelOptionKey(systemMatched),
    activeLabel: systemMatched.label,
  };
}

export interface AIChatViewProps {
  initialTelemetry?: TelemetrySnapshot | null;
  initialPrompt?: string;
  onNavigateToLedger: () => void;
  onNavigateToOverview?: () => void;
  onDataMutated: () => Promise<void> | void;
  onModelChanged?: () => Promise<void> | void;
  settingsVersion?: number;
  providerLabel?: string;
}

export const AIChatView: React.FC<AIChatViewProps> = ({
  initialTelemetry = null,
  initialPrompt,
  onNavigateToLedger,
  onNavigateToOverview,
  onDataMutated,
  onModelChanged,
  settingsVersion = 0,
  providerLabel,
}) => {
  const { showToast } = useToast();
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot | null>(initialTelemetry || null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadingMode, setLoadingMode] = useState<'text' | 'receipt' | 'voice' | null>(null);
  const [museWaitSeconds, setMuseWaitSeconds] = useState<number>(0);
  const [isHistoryLoading, setIsHistoryLoading] = useState<boolean>(true);
  const [hasOlderMessages, setHasOlderMessages] = useState<boolean>(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState<boolean>(false);
  const [loadOlderError, setLoadOlderError] = useState<string | null>(null);
  const [isResetting, setIsResetting] = useState<boolean>(false);
  const [isConfirmingReset, setIsConfirmingReset] = useState<boolean>(false);
  const [clearChatError, setClearChatError] = useState<string | null>(null);
  const [activePrompt, setActivePrompt] = useState<string>(initialPrompt || '');
  const [availableModels, setAvailableModels] = useState<AvailableAIModel[]>([DEFAULT_SYSTEM_MODEL]);
  const [activeModelKey, setActiveModelKey] = useState<string>(getModelOptionKey(DEFAULT_SYSTEM_MODEL));
  const [activeModelLabel, setActiveModelLabel] = useState<string>(DEFAULT_SYSTEM_MODEL.label);
  const [isSwitchingModel, setIsSwitchingModel] = useState<boolean>(false);
  const [modelSwitchError, setModelSwitchError] = useState<string | null>(null);
  const [sharedQuota, setSharedQuota] = useState<SharedQuotaStatus | null>(null);
  const [isCustomAiEnabled, setIsCustomAiEnabled] = useState<boolean>(false);

  const feedScrollRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const skipAutoScrollRef = useRef<boolean>(false);
  const historyEpochRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  // Sync initialPrompt prop if it changes
  useEffect(() => {
    if (initialPrompt !== undefined) {
      setActivePrompt(initialPrompt);
    }
  }, [initialPrompt]);

  // Sync initialTelemetry prop if it changes
  useEffect(() => {
    if (initialTelemetry) {
      setTelemetry(initialTelemetry);
    }
  }, [initialTelemetry]);

  // Load chat history on mount
  useEffect(() => {
    let isMounted = true;
    const epoch = ++historyEpochRef.current;
    const loadHistory = async () => {
      try {
        const history = await apiClient.getChatMessages(50, 0);
        if (isMounted && historyEpochRef.current === epoch && Array.isArray(history)) {
          setMessages(history);
          setHasOlderMessages(history.length >= 50);
        }
      } catch (err) {
        console.error('Failed to load chat messages:', err);
      } finally {
        if (isMounted) {
          setIsHistoryLoading(false);
        }
      }
    };
    loadHistory();
    return () => {
      isMounted = false;
    };
  }, []);

  const applyAiSettingsState = useCallback((ai: AISettingsResponse, fallback?: AvailableAIModel[]) => {
    const resolved = resolveActiveModelState(ai, fallback);
    setAvailableModels(resolved.models);
    setActiveModelKey(resolved.activeKey);
    setActiveModelLabel(resolved.activeLabel);
    setSharedQuota(ai.shared_quota ?? null);
    setIsCustomAiEnabled(Boolean(ai.is_custom_ai_enabled && ai.provider === 'CUSTOM'));
  }, []);

  const refreshModelSettings = useCallback(async () => {
    try {
      const settings = await apiClient.getSettings?.();
      if (!isMountedRef.current || !settings?.ai) return;
      applyAiSettingsState(settings.ai);
    } catch {
      // Keep default Shared Platform fallback if settings fail or are unmocked in tests
    }
  }, [applyAiSettingsState]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Load available AI models and active model from settings (syncs on settingsVersion)
  useEffect(() => {
    void refreshModelSettings();
  }, [settingsVersion, refreshModelSettings]);

  // Muse (exhibition bridge) can hold a request for ~85s, so its waiting
  // label escalates with elapsed time. Other models keep the legacy label.
  const isMuseActive = activeModelKey === 'SYSTEM:muse';
  useEffect(() => {
    if (!isLoading || !isMuseActive) {
      setMuseWaitSeconds(0);
      return;
    }
    setMuseWaitSeconds(0);
    const interval = setInterval(() => {
      setMuseWaitSeconds((prev) => prev + 0.5);
    }, 500);
    return () => clearInterval(interval);
  }, [isLoading, isMuseActive]);

  // Smooth scroll to latest message (skipped when prepending older history)
  useEffect(() => {
    if (skipAutoScrollRef.current) {
      skipAutoScrollRef.current = false;
      return;
    }
    const feedEl = feedScrollRef.current;
    if (feedEl && feedEl.scrollHeight > feedEl.clientHeight) {
      feedEl.scrollTop = feedEl.scrollHeight;
      return;
    }
    messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [messages, isLoading]);

  const handleLoadOlderMessages = async () => {
    if (isLoadingOlder || messages.length === 0) return;
    const epoch = historyEpochRef.current;
    const oldestId = messages[0].id;
    setIsLoadingOlder(true);
    setLoadOlderError(null);
    try {
      const older = await apiClient.getChatMessages(50, 0, oldestId);
      if (historyEpochRef.current !== epoch) return;
      if (Array.isArray(older)) {
        const seenIds = new Set(messages.map((m) => m.id));
        const uniqueOlder = older.filter((m) => !seenIds.has(m.id));
        if (uniqueOlder.length > 0) {
          skipAutoScrollRef.current = true;
          setMessages((prev) => {
            const currentIds = new Set(prev.map((m) => m.id));
            const deduped = uniqueOlder.filter((m) => !currentIds.has(m.id));
            return deduped.length > 0 ? [...deduped, ...prev] : prev;
          });
        }
        setHasOlderMessages(older.length >= 50);
      }
    } catch (err: any) {
      if (historyEpochRef.current !== epoch) return;
      setLoadOlderError(
        normalizeApiError(
          err,
          'Gagal memuat pesan sebelumnya. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      if (historyEpochRef.current === epoch) {
        setIsLoadingOlder(false);
      }
    }
  };

  const handleSubmit = async (text: string, file: File | null): Promise<boolean> => {
    const trimmed = text.trim();
    if (!trimmed && !file) return false;

    const tempUserMsgId = `user-${Date.now()}`;
    const userMsgContent = file
      ? (trimmed ? `${trimmed}\n[Struk: ${file.name}]` : `[Struk: ${file.name}]`)
      : trimmed;

    const userMsg: ChatMessageItem = {
      id: tempUserMsgId,
      role: 'user',
      content: userMsgContent,
      created_at: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setIsLoading(true);
    setLoadingMode(file ? 'receipt' : 'text');

    try {
      let res;
      if (file) {
        res = await apiClient.submitChatReceipt(file, trimmed || undefined);
      } else {
        res = await apiClient.submitChatMessage(trimmed);
      }

      setActivePrompt('');

      const assistantMsg: ChatMessageItem = {
        id: res.message_id || `asst-${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        transaction: res.transaction,
        draft: res.draft,
        bridge_fallback: res.bridge_fallback,
        metadata: { traces: res.traces, thought: res.thought || (res as any).thought },
        created_at: new Date().toISOString(),
      };

      setMessages((prev) => [...prev, assistantMsg]);

      if (res.telemetry) {
        setTelemetry(res.telemetry);
      }
      if (res.transaction || res.telemetry) {
        await onDataMutated();
      }
      return true;
    } catch (err: any) {
      const errorMsg: ChatMessageItem = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content: normalizeApiError(
          err,
          'Pesan Anda gagal diproses karena kendala sementara. Periksa koneksi Anda lalu coba kirim ulang.'
        ),
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, errorMsg]);
      return false;
    } finally {
      setIsLoading(false);
      setLoadingMode(null);
      void refreshModelSettings();
    }
  };

  const handleVoiceSubmit = async (blob: Blob, caption?: string): Promise<boolean> => {
    const tempUserMsgId = `user-voice-${Date.now()}`;
    const userMsgContent = caption
      ? `[Pesan Suara]: ${caption}`
      : '[Pesan Suara]';

    const userMsg: ChatMessageItem = {
      id: tempUserMsgId,
      role: 'user',
      content: userMsgContent,
      created_at: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setIsLoading(true);
    setLoadingMode('voice');

    try {
      const res = await apiClient.submitChatVoice(blob, caption);

      setActivePrompt('');

      const assistantMsg: ChatMessageItem = {
        id: res.message_id || `asst-${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        transaction: res.transaction,
        draft: res.draft,
        bridge_fallback: res.bridge_fallback,
        metadata: { traces: res.traces, thought: res.thought || (res as any).thought },
        created_at: new Date().toISOString(),
      };

      setMessages((prev) => [...prev, assistantMsg]);

      if (res.telemetry) {
        setTelemetry(res.telemetry);
      }
      if (res.transaction || res.telemetry) {
        await onDataMutated();
      }
      return true;
    } catch (err: any) {
      const errorMsg: ChatMessageItem = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content: normalizeApiError(
          err,
          'Pesan suara Anda gagal diproses karena kendala sementara. Periksa koneksi Anda lalu coba kirim ulang.'
        ),
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, errorMsg]);
      return false;
    } finally {
      setIsLoading(false);
      setLoadingMode(null);
      void refreshModelSettings();
    }
  };

  const handleRequestResetChat = () => {
    setClearChatError(null);
    setIsConfirmingReset(true);
  };

  const handleConfirmResetChat = async () => {
    setIsResetting(true);
    setClearChatError(null);
    try {
      await apiClient.clearChatMessages();
      historyEpochRef.current += 1;
      setMessages([]);
      setHasOlderMessages(false);
      setIsLoadingOlder(false);
      setLoadOlderError(null);
      setIsConfirmingReset(false);
    } catch (err: unknown) {
      setClearChatError(
        normalizeApiError(
          err,
          'Riwayat percakapan gagal dihapus karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsResetting(false);
    }
  };

  const handleCancelTransaction = async (transactionId: string) => {
    try {
      await apiClient.deleteTransaction(transactionId);
      await onDataMutated();
    } catch (err) {
      console.error('Failed to cancel transaction:', err);
      throw err;
    }
  };

  const handleConfirmDraft = async (draftId: string) => {
    const res = await apiClient.confirmDraft(draftId);
    setMessages((prev) =>
      prev.map((msg) =>
        msg.draft?.id === draftId
          ? { ...msg, draft: res.draft, transaction: res.transaction ?? msg.transaction }
          : msg
      )
    );
    if (res.telemetry) {
      setTelemetry(res.telemetry);
    }
    await onDataMutated();
  };

  const handleCancelDraft = async (draftId: string) => {
    const res = await apiClient.cancelDraft(draftId);
    setMessages((prev) =>
      prev.map((msg) => (msg.draft?.id === draftId ? { ...msg, draft: res.draft } : msg))
    );
  };

  const handleSelectModel = async (option: AvailableAIModel) => {
    const targetKey = getModelOptionKey(option);
    if (targetKey === activeModelKey || isSwitchingModel) return;

    setModelSwitchError(null);
    setIsSwitchingModel(true);
    try {
      const updated = await apiClient.switchActiveAIModel({
        provider: option.source,
        profile_id: option.profile_id ?? null,
        shared_model_id: option.source === 'SYSTEM' ? (option.shared_model_id ?? null) : null,
        model: option.model,
      });
      if (updated) {
        applyAiSettingsState(updated, availableModels);
      } else {
        setActiveModelKey(targetKey);
        setActiveModelLabel(option.label);
        setIsCustomAiEnabled(option.source === 'CUSTOM');
      }
      await onModelChanged?.();
      showToast({ type: 'success', message: 'Model AI aktif berhasil diubah.' });
    } catch (err: any) {
      setModelSwitchError(
        normalizeApiError(
          err,
          'Model AI aktif gagal diganti karena kendala sementara. Periksa koneksi Anda lalu coba lagi.'
        )
      );
    } finally {
      setIsSwitchingModel(false);
    }
  };

  const effectiveProviderLabel = providerLabel || activeModelLabel;
  const loadingLabel =
    isLoading && isMuseActive
      ? museWaitSeconds < 3
        ? 'Mengantre ke Muse...'
        : museWaitSeconds <= 20
          ? 'Muse sedang membaca...'
          : 'Masih menunggu Muse, antrean pameran bisa agak lama...'
      : loadingMode === 'receipt'
        ? 'Membaca struk...'
        : loadingMode === 'voice'
          ? 'Mentranskripsi pesan suara...'
          : 'Memproses pesan...';

  return (
    <div className="flex-1 min-h-0 h-full w-full flex flex-col min-w-0 bg-white/80 dark:bg-[#141417] backdrop-blur-2xl border border-slate-200/80 dark:border-zinc-800/80 rounded-[28px] shadow-xl overflow-hidden relative">
      {/* Top Telemetry Strip */}
      <div className="shrink-0 z-20 backdrop-blur-2xl bg-white/75 dark:bg-[#141417]/95 border-b border-slate-200/80 dark:border-zinc-800/80 shadow-xs">
        <ChatTelemetryStrip
          telemetry={telemetry}
          onResetChat={handleRequestResetChat}
          isResetting={isResetting}
          providerLabel={effectiveProviderLabel}
          sharedQuota={sharedQuota}
          isCustomAiEnabled={isCustomAiEnabled}
          onNavigateToOverview={onNavigateToOverview}
        />
      </div>

      {isConfirmingReset && (
        <div
          role="region"
          aria-label="Konfirmasi hapus riwayat percakapan"
          className="shrink-0 px-4 sm:px-6 py-2.5 bg-rose-500/10 border-b border-rose-500/30 flex flex-wrap items-center justify-between gap-2 text-xs z-20"
        >
          <span className="font-bold text-rose-700 dark:text-rose-300">
            Hapus seluruh riwayat percakapan? Riwayat percakapan akan dihapus permanen, sedangkan transaksi di Riwayat Transaksi tetap tersimpan.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsConfirmingReset(false)}
              disabled={isResetting}
              className="px-3 py-1.5 rounded-xl font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-zinc-800 min-h-[38px] transition-colors"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={handleConfirmResetChat}
              disabled={isResetting}
              className="px-3 py-1.5 rounded-xl font-extrabold bg-rose-600 hover:bg-rose-500 text-white min-h-[38px] disabled:opacity-50 transition-colors"
            >
              Hapus Riwayat
            </button>
          </div>
        </div>
      )}

      {clearChatError && (
        <div
          role="alert"
          className="shrink-0 mx-4 sm:mx-6 mt-3 px-3.5 py-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
            <span>{clearChatError}</span>
          </div>
          <button
            type="button"
            onClick={() => setClearChatError(null)}
            aria-label="Tutup pesan kesalahan riwayat"
            className="text-rose-700 dark:text-rose-300 hover:text-rose-900 dark:hover:text-white p-1.5 min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Middle Scrollable Feed */}
      <div
        ref={feedScrollRef}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 lg:px-8 py-4 sm:py-6"
      >
        <div data-testid="chat-feed-column" className="w-full min-h-full flex flex-col space-y-5">
          <ChatMessageList
            messages={messages}
            isAiLoading={isLoading}
            loadingLabel={loadingLabel}
            isHistoryLoading={isHistoryLoading}
            hasOlderMessages={hasOlderMessages}
            isLoadingOlder={isLoadingOlder}
            loadOlderError={loadOlderError}
            onLoadOlder={handleLoadOlderMessages}
            onCancelTransaction={handleCancelTransaction}
            onConfirmDraft={handleConfirmDraft}
            onCancelDraft={handleCancelDraft}
            onViewLedger={onNavigateToLedger}
            onSelectPrompt={(prompt) => setActivePrompt(prompt)}
          />
          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* Pinned Bottom Omni Input */}
      <div className="shrink-0 px-4 sm:px-6 lg:px-8 py-3 sm:py-4 bg-white/85 dark:bg-[#141417]/95 backdrop-blur-2xl border-t border-slate-200/80 dark:border-zinc-800/80 shadow-lg relative z-20">
        <div data-testid="chat-composer-column" className="w-full">
          {modelSwitchError && (
            <div
              role="alert"
              className="mb-2 px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-center justify-between gap-2"
            >
              <span>{modelSwitchError}</span>
              <button
                type="button"
                onClick={() => setModelSwitchError(null)}
                aria-label="Tutup pesan kesalahan model"
                className="text-rose-700 dark:text-rose-300 hover:text-rose-900 dark:hover:text-white p-1.5 min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-xl shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          <ChatOmniInput
            onSubmit={handleSubmit}
            onVoiceSubmit={handleVoiceSubmit}
            isLoading={isLoading}
            initialPrompt={activePrompt}
            availableModels={availableModels}
            activeModelKey={activeModelKey}
            activeModelLabel={activeModelLabel}
            isSwitchingModel={isSwitchingModel}
            onSelectModel={handleSelectModel}
          />
        </div>
      </div>
    </div>
  );
};