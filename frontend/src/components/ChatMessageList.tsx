import React, { useEffect, useRef, useState } from 'react';
import { Sparkles, ArrowRight, Copy, Check, ChevronDown, ChevronUp, Loader2, AlertCircle } from 'lucide-react';
import { ChatMessageItem } from '../types/api';
import { useToast } from '../context/ToastContext';
import { ChatTransactionCard } from './ChatTransactionCard';
import { ChatDraftCard } from './ChatDraftCard';

export interface ChatMessageListProps {
  messages: ChatMessageItem[];
  isAiLoading?: boolean;
  loadingLabel?: string;
  isHistoryLoading?: boolean;
  hasOlderMessages?: boolean;
  isLoadingOlder?: boolean;
  loadOlderError?: string | null;
  onLoadOlder?: () => void;
  onCancelTransaction: (transactionId: string) => Promise<void> | void;
  onConfirmDraft?: (draftId: string) => Promise<void> | void;
  onCancelDraft?: (draftId: string) => Promise<void> | void;
  onViewLedger?: () => void;
  onSelectPrompt?: (prompt: string) => void;
}

const DEFAULT_PROMPTS = [
  'Berapa Saldo Bebas Pakai saya hari ini?',
  'Makan siang Padang 35rb pakai BCA',
  'Beli bensin Pertamax 50rb tunai',
  'Gaji bulan ini 10jt masuk Mandiri',
];

const TRACE_STEP_LABELS: Record<string, string> = {
  get_runway_telemetry: 'Memeriksa Saldo Bebas Pakai dan Batas Aman Harian Anda',
  get_dashboard_summary: 'Memeriksa ringkasan kondisi keuangan Anda',
  get_accounts: 'Memeriksa daftar rekening Anda',
  get_vaults: 'Memeriksa daftar Pos Dana Anda',
  record_transaction: 'Menyiapkan draf transaksi untuk konfirmasi Anda',
  create_transaction: 'Mencatat transaksi baru ke rekening Anda',
  get_transactions: 'Membaca Riwayat Transaksi Anda',
  get_categories: 'Memeriksa daftar kategori anggaran Anda',
  simulate_purchase: 'Menghitung dampak rencana belanja terhadap Batas Aman Harian',
};

function formatTraceStepLabel(toolName?: string): string {
  if (!toolName) return 'Menyusun jawaban untuk Anda';
  return TRACE_STEP_LABELS[toolName] || `Memproses langkah pemeriksaan (${toolName})`;
}

const formatTime = (isoString?: string): string => {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
};

export const ChatMessageList: React.FC<ChatMessageListProps> = ({
  messages,
  isAiLoading = false,
  loadingLabel = 'Sedang menganalisis...',
  isHistoryLoading = false,
  hasOlderMessages = false,
  isLoadingOlder = false,
  loadOlderError = null,
  onLoadOlder,
  onCancelTransaction,
  onConfirmDraft,
  onCancelDraft,
  onViewLedger,
  onSelectPrompt,
}) => {
  const { showToast } = useToast();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});

  // Hanya pesan yang baru tiba yang beranimasi masuk (animate-fade-in:
  // 150ms fade/slide, dimatikan aturan prefers-reduced-motion global).
  // Riwayat awal / hasil muat-ulang tidak ikut beranimasi.
  const seenMessageIdsRef = useRef<Set<string> | null>(null);
  const isNewMessage = (id: string) =>
    seenMessageIdsRef.current !== null && !seenMessageIdsRef.current.has(id);
  useEffect(() => {
    seenMessageIdsRef.current = isHistoryLoading
      ? null
      : new Set(messages.map((msg) => msg.id));
  }, [messages, isHistoryLoading]);

  const handleCopy = async (id: string, text: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      showToast({ type: 'error', message: 'Gagal menyalin otomatis. Salin teks secara manual.' });
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 2000);
    } catch {
      showToast({ type: 'error', message: 'Gagal menyalin otomatis. Salin teks secara manual.' });
    }
  };

  const toggleTrace = (id: string) => {
    setExpandedTraces((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  if (isHistoryLoading) {
    return (
      <div
        role="status"
        aria-label="Memuat riwayat percakapan..."
        className="space-y-4 py-4 animate-pulse select-none"
      >
        <div className="flex items-start gap-3 max-w-[80%]">
          <div className="w-8 h-8 rounded-xl bg-slate-200 dark:bg-zinc-800 shrink-0" />
          <div className="space-y-2 flex-1">
            <div className="h-4 bg-slate-200 dark:bg-zinc-800 rounded-xl w-3/4" />
            <div className="h-3 bg-slate-100 dark:bg-zinc-800/60 rounded-xl w-1/2" />
          </div>
        </div>
        <div className="flex flex-col items-end">
          <div className="h-10 bg-slate-200 dark:bg-zinc-800 rounded-2xl w-48" />
        </div>
        <div className="flex items-start gap-3 max-w-[80%]">
          <div className="w-8 h-8 rounded-xl bg-slate-200 dark:bg-zinc-800 shrink-0" />
          <div className="space-y-2 flex-1">
            <div className="h-4 bg-slate-200 dark:bg-zinc-800 rounded-xl w-2/3" />
            <div className="h-3 bg-slate-100 dark:bg-zinc-800/60 rounded-xl w-1/3" />
          </div>
        </div>
      </div>
    );
  }

  if (messages.length === 0 && !isAiLoading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center py-10 px-4 text-center select-none">
        <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-500 mb-3 shadow-lg shadow-emerald-900/10">
          <Sparkles className="w-7 h-7 text-emerald-500" />
        </div>
        <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">Asisten AI</h3>
        <p className="text-xs sm:text-sm text-slate-600 dark:text-zinc-400 font-medium max-w-2xl mt-1 mb-6 leading-relaxed">
          Catat transaksi cepat, unggah foto struk, kirim pesan suara, atau konsultasikan Batas Aman Harian dan Pos Dana Anda.
        </p>

        {onSelectPrompt && (
          <div className="w-full max-w-2xl space-y-2 text-left">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-400 block px-1">
              Contoh Pertanyaan Cepat
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {DEFAULT_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => onSelectPrompt(prompt)}
                  className="group flex items-center justify-between p-3 rounded-2xl bg-white/80 dark:bg-[#141417]/90 hover:bg-slate-100 dark:hover:bg-zinc-800/50 border border-slate-200/80 dark:border-zinc-800/80 text-left transition-all active:scale-[0.98] min-h-[44px] shadow-xs"
                >
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200 group-hover:text-emerald-700 dark:group-hover:text-emerald-400 line-clamp-2">
                    {prompt}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 text-slate-600 dark:text-zinc-400 group-hover:text-emerald-700 dark:group-hover:text-emerald-400 shrink-0 ml-2 transition-colors" />
                </button>
              ))}
            </div>
          </div>
        )}

        <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium max-w-2xl mt-6 leading-relaxed">
          Asisten AI membantu merapikan catatan keuangan Anda dan bukan penasihat keuangan profesional. Periksa kembali nominal transaksi sebelum mengambil keputusan penting.
        </p>
      </div>
    );
  }

  return (
    <div role="log" aria-live="polite" className="space-y-5">
      {hasOlderMessages && onLoadOlder && (
        <div className="flex flex-col items-center gap-2 pb-1">
          <button
            type="button"
            onClick={onLoadOlder}
            disabled={isLoadingOlder}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-zinc-300 bg-slate-100/90 hover:bg-slate-200/80 dark:bg-zinc-900/80 dark:hover:bg-zinc-800 border border-slate-200/80 dark:border-zinc-800 min-h-[38px] disabled:opacity-50 transition-colors shadow-xs"
          >
            {isLoadingOlder ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Memuat pesan lebih lama...</span>
              </>
            ) : (
              <span>Muat pesan lebih lama</span>
            )}
          </button>
          {loadOlderError && (
            <div
              role="alert"
              className="w-full max-w-md px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-center gap-2"
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-500" />
              <span>{loadOlderError}</span>
            </div>
          )}
        </div>
      )}
      {messages.map((msg) => {
        const isUser = msg.role === 'user';
        const formattedTime = formatTime(msg.created_at);

        if (isUser) {
          return (
            <div
              key={msg.id}
              className={`${isNewMessage(msg.id) ? 'animate-fade-in ' : ''}flex flex-col items-end`}
            >
              <div className="max-w-[86%] sm:max-w-[75%] rounded-2xl rounded-tr-xs bg-zinc-800 text-white dark:bg-zinc-800 dark:text-zinc-100 px-4 py-3 text-xs sm:text-sm font-medium shadow-md shadow-zinc-900/10 leading-relaxed whitespace-pre-wrap break-words select-text">
                {msg.content}
              </div>
              {formattedTime && (
                <span className="text-[10px] text-slate-600 dark:text-zinc-400 font-semibold mt-1.5 px-1">{formattedTime}</span>
              )}
            </div>
          );
        }

        const rawTraces = msg.metadata?.traces ?? (msg as any).traces;
        const traces: Array<any> = Array.isArray(rawTraces) ? rawTraces : [];
        const thought = msg.metadata?.thought ?? (msg as any).thought;
        const hasTracesOrThought = traces.length > 0 || Boolean(thought);
        const isTraceOpen = Boolean(expandedTraces[msg.id]);

        return (
          <div
            key={msg.id}
            className={`${isNewMessage(msg.id) ? 'animate-fade-in ' : ''}flex items-start gap-2.5 sm:gap-3 max-w-[92%] sm:max-w-[85%]`}
          >
            <div
              className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-500 shrink-0 mt-0.5 shadow-xs"
              aria-label="Asisten AI"
            >
              <Sparkles className="w-4 h-4 text-emerald-500" />
            </div>

            <div className="flex flex-col gap-2 min-w-0">
              {/* ponytail: traces accordion supports single-turn or multi-turn hops; upgrade to full streaming trace steps if backend enables SSE token streaming. */}
              {hasTracesOrThought && (
                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={() => toggleTrace(msg.id)}
                    aria-expanded={isTraceOpen}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-xl bg-zinc-100 hover:bg-zinc-200/80 dark:bg-zinc-900/80 dark:hover:bg-zinc-800/80 border border-slate-200 dark:border-zinc-800/80 text-zinc-700 dark:text-zinc-300 text-xs font-semibold transition-all active:scale-[0.99] w-fit shadow-xs"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 inline mr-1" />
                    <span>
                      {traces.length > 0
                        ? `Proses Berpikir & Aktivitas (${traces.length} langkah)`
                        : 'Proses Berpikir & Aktivitas'}
                    </span>
                    {isTraceOpen ? (
                      <ChevronUp className="w-3.5 h-3.5 ml-0.5 text-slate-600 dark:text-zinc-400" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 ml-0.5 text-slate-600 dark:text-zinc-400" />
                    )}
                  </button>

                  {isTraceOpen && (
                    <div className="space-y-2 p-2.5 sm:p-3 rounded-xl bg-slate-50/80 dark:bg-zinc-900/80 border border-slate-200/80 dark:border-zinc-800/80 text-xs animate-fade-in select-text">
                      {thought && (
                        <div className="p-2.5 rounded-lg bg-zinc-100 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800/80 text-zinc-700 dark:text-zinc-300 text-xs leading-relaxed select-text">
                          <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-400 block mb-0.5">
                            Ringkasan Pertimbangan Asisten AI
                          </span>
                          <p className="italic font-sans">"{thought}"</p>
                        </div>
                      )}

                      {traces.map((trace, idx) => {
                        const stepNum = trace.hop || idx + 1;
                        const toolName = trace.tool_name;
                        const traceThought = trace.thought;
                        const hasArgs =
                          trace.tool_args &&
                          (typeof trace.tool_args === 'object'
                            ? Object.keys(trace.tool_args).length > 0
                            : true);
                        const hasObservation =
                          trace.observation !== undefined && trace.observation !== null;

                        return (
                          <div
                            key={idx}
                            className="p-2.5 rounded-lg bg-white/90 dark:bg-zinc-950/80 border border-slate-200/80 dark:border-zinc-800/80 space-y-1.5"
                          >
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold font-mono bg-zinc-200/80 dark:bg-zinc-800/80 text-zinc-700 dark:text-zinc-300">
                                Langkah {stepNum}
                              </span>
                              <span className="text-xs font-bold text-slate-800 dark:text-zinc-200">
                                {formatTraceStepLabel(toolName)}
                              </span>
                            </div>

                            {traceThought && traceThought !== thought && (
                              <p className="text-[11px] italic text-slate-600 dark:text-zinc-400 font-sans pl-1">
                                "{traceThought}"
                              </p>
                            )}

                            {(toolName || hasArgs || hasObservation) && (
                              <details className="pt-1">
                                <summary className="cursor-pointer text-[11px] font-semibold text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200 select-none">
                                  Detail teknis langkah
                                </summary>
                                <div className="mt-1.5 space-y-1.5">
                                  {toolName && (
                                    <div className="text-[11px] text-slate-700 dark:text-zinc-300">
                                      Alat sistem:{' '}
                                      <code className="font-mono text-zinc-800 dark:text-zinc-200 px-1 py-0.5 rounded bg-zinc-100 dark:bg-zinc-900 text-[11px]">
                                        {toolName}
                                      </code>
                                    </div>
                                  )}
                                  {hasArgs && (
                                    <div className="text-[11px] font-mono bg-slate-100/90 dark:bg-zinc-900/90 rounded p-2 text-slate-700 dark:text-zinc-300 overflow-x-auto border border-slate-200/50 dark:border-zinc-800/80">
                                      <span className="text-[10px] font-sans font-bold uppercase tracking-wider text-slate-600 dark:text-zinc-400 block mb-0.5">
                                        Parameter
                                      </span>
                                      <pre className="whitespace-pre-wrap break-words select-text cursor-text">
                                        {JSON.stringify(trace.tool_args, null, 2)}
                                      </pre>
                                    </div>
                                  )}
                                  {hasObservation && (
                                    <div className="text-[11px] font-mono bg-slate-100/90 dark:bg-zinc-900/90 rounded p-2 text-slate-700 dark:text-zinc-300 overflow-x-auto border border-slate-200/50 dark:border-zinc-800/80">
                                      <span className="text-[10px] font-sans font-bold uppercase tracking-wider text-slate-600 dark:text-zinc-400 block mb-0.5">
                                        Hasil Pemeriksaan
                                      </span>
                                      <pre className="whitespace-pre-wrap break-words select-text cursor-text">
                                        {typeof trace.observation === 'object'
                                          ? JSON.stringify(trace.observation, null, 2)
                                          : String(trace.observation)}
                                      </pre>
                                    </div>
                                  )}
                                </div>
                              </details>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-2xl rounded-tl-xs bg-white dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 px-4 py-3 text-xs sm:text-sm text-slate-900 dark:text-white font-medium shadow-md shadow-black/5 leading-relaxed whitespace-pre-wrap break-words select-text cursor-text">
                {msg.content}
              </div>

              {(msg.bridge_fallback || msg.metadata?.bridge_fallback) && (
                <p
                  data-testid="bridge-fallback-hint"
                  className="text-[11px] sm:text-xs text-amber-800 dark:text-amber-300 font-medium px-1 leading-relaxed"
                >
                  Muse belum bisa menjawab saat ini. Pilih model provider biasa dari pemilih model
                  di bawah lalu kirim ulang, atau catat transaksi secara manual.
                </p>
              )}

              {msg.draft && onConfirmDraft && onCancelDraft && (
                <ChatDraftCard draft={msg.draft} onConfirm={onConfirmDraft} onCancel={onCancelDraft} />
              )}

              {msg.transaction && (
                <ChatTransactionCard
                  transaction={msg.transaction}
                  onCancel={onCancelTransaction}
                  onViewLedger={onViewLedger}
                />
              )}

              <div className="flex items-center gap-2 mt-1.5 px-1">
                {formattedTime && (
                  <span className="text-[10px] text-slate-600 dark:text-zinc-400 font-semibold">{formattedTime}</span>
                )}
                <button
                  type="button"
                  onClick={() => handleCopy(msg.id, msg.content)}
                  aria-label="Salin teks tanggapan"
                  className="inline-flex items-center justify-center gap-1 text-[11px] font-medium text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200 transition-colors min-h-[38px] min-w-[38px] py-1.5 px-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800"
                >
                  {copiedId === msg.id ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span className="text-emerald-700 dark:text-emerald-400 font-semibold">Tersalin</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Salin</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        );
      })}

      {/* AI Thinking/Typing Indicator */}
      {isAiLoading && (
        <div className="animate-fade-in flex items-start gap-2.5 sm:gap-3 max-w-[92%] sm:max-w-[85%]">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-500 shrink-0 mt-0.5">
            <Sparkles className="w-4 h-4 text-emerald-500" />
          </div>
          <div
            role="status"
            aria-label="Sedang mengetik..."
            className="rounded-2xl rounded-tl-xs bg-white dark:bg-[#141417] border border-slate-200/80 dark:border-zinc-800/80 px-4 py-3 flex items-center gap-1.5 shadow-md shadow-black/5"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-pulse" style={{ animationDelay: '0ms' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-pulse" style={{ animationDelay: '150ms' }} />
            <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] animate-pulse" style={{ animationDelay: '300ms' }} />
            <span className="text-xs text-slate-600 dark:text-zinc-400 ml-2 font-bold">{loadingLabel}</span>
          </div>
        </div>
      )}
    </div>
  );
};