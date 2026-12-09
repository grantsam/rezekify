import React, { useState, useRef, useEffect } from 'react';
import { Button } from '@heroui/react';
import {
  Terminal,
  Camera,
  Mic,
  Square,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  UtensilsCrossed,
  Fuel,
  Wifi,
  Sparkles,
} from 'lucide-react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  MAX_UPLOAD_BYTES,
  MEDIA_ERROR_MESSAGES,
  formatRecordingDuration,
  resolveSupportedAudioMimeType,
  validateAndCompressReceiptFile,
} from '../utils/mediaValidation';
import { TAUT_EASE } from '../utils/motion';

const TOAST_VARIANTS = {
  initial: { opacity: 0, y: 16, scale: 0.95 },
  enter: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.18, ease: TAUT_EASE } },
  exit: { opacity: 0, y: 16, scale: 0.95, transition: { duration: 0.14, ease: TAUT_EASE } },
};

export interface QuickCaptureBarProps {
  onSubmit: (input: string | { text: string; file: File | null }, file?: File | null) => Promise<void> | void;
  onVoiceSubmit: (blob: Blob, caption?: string) => Promise<void> | void;
  isLoading?: boolean;
  toastMessage?: { text: string; isError?: boolean } | null;
  onDismissToast?: () => void;
  draftText?: string;
  onDraftConsumed?: () => void;
  onOpenChat?: (prompt?: string) => void;
}

export const QuickCaptureBar: React.FC<QuickCaptureBarProps> = ({
  onSubmit,
  onVoiceSubmit,
  isLoading = false,
  toastMessage = null,
  onDismissToast,
  draftText,
  onDraftConsumed,
  onOpenChat,
}) => {
  const [text, setText] = useState<string>('');
  const [file, setFile] = useState<File | null>(null);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordingSeconds, setRecordingSeconds] = useState<number>(0);
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const shouldReduceMotion = useReducedMotion();

  const textInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (draftText) {
      setText(draftText);
      textInputRef.current?.focus();
      onDraftConsumed?.();
    }
  }, [draftText, onDraftConsumed]);

  // Auto-dismiss toast after 4 seconds
  useEffect(() => {
    if (!toastMessage || !onDismissToast) return;
    const timer = setTimeout(() => {
      onDismissToast();
    }, 4000);
    return () => clearTimeout(timer);
  }, [toastMessage, onDismissToast]);

  // Clean up media resources on unmount
  useEffect(() => {
    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  const handleFileChange = (selectedFile: File | null) =>
    validateAndCompressReceiptFile(selectedFile, {
      setError: setInputError,
      setFile,
      clearInput: () => {
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      },
    });

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileChange(e.dataTransfer.files[0]);
    }
  };

  const submitPayload = () => {
    const trimmed = text.trim();
    if (!trimmed && !file) return;
    if (isLoading) return;

    if (onSubmit.length === 2) {
      (onSubmit as (t: string, f: File | null) => void)(trimmed, file);
    } else {
      (onSubmit as (p: { text: string; file: File | null }) => void)({ text: trimmed, file });
    }

    setText('');
    setFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitPayload();
    }
  };

  const handleStartRecording = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setInputError(MEDIA_ERROR_MESSAGES.MIC_UNAVAILABLE);
      return;
    }
    setInputError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const mimeType = resolveSupportedAudioMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const audioBlob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        if (audioBlob.size > MAX_UPLOAD_BYTES) {
          setInputError(MEDIA_ERROR_MESSAGES.FILE_TOO_LARGE);
          cleanupRecordingState();
          return;
        }
        if (audioBlob.size > 0) {
          onVoiceSubmit(audioBlob, text.trim() || undefined);
        }
        cleanupRecordingState();
      };

      recorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);

      timerIntervalRef.current = setInterval(() => {
        setRecordingSeconds((prev) => {
          if (prev >= 60) {
            handleStopRecording();
            return 60;
          }
          return prev + 1;
        });
      }, 1000);
    } catch {
      setInputError(MEDIA_ERROR_MESSAGES.MIC_UNAVAILABLE);
      cleanupRecordingState();
    }
  };

  const cleanupRecordingState = () => {
    setIsRecording(false);
    setRecordingSeconds(0);
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  };

  const handleStopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
    }
  };

  const handleCancelRecording = () => {
    audioChunksRef.current = [];
    if (mediaRecorderRef.current) {
      mediaRecorderRef.current.onstop = null;
      if (mediaRecorderRef.current.state === 'recording') {
        mediaRecorderRef.current.stop();
      }
    }
    cleanupRecordingState();
  };

  return (
    <div
      className="relative w-full text-left select-none"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Inline validation error banner */}
      {inputError && (
        <div
          role="alert"
          className="mb-2 px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
            <span>{inputError}</span>
          </div>
          <button
            type="button"
            onClick={() => setInputError(null)}
            aria-label="Tutup pesan kesalahan"
            className="text-rose-600 dark:text-rose-300 hover:text-rose-800 dark:hover:text-white p-0.5 rounded shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Command Strip */}
      <div
        className={`h-12 rounded-2xl bg-white/80 dark:bg-[#141417] backdrop-blur-xl border px-3 flex items-center gap-2.5 transition-all shadow-lg shadow-black/5 ${
          isDraggingOver
            ? 'border-emerald-500 bg-emerald-500/10 ring-2 ring-emerald-500/30'
            : isRecording
            ? 'border-rose-500/50 bg-rose-500/10'
            : 'border-slate-200/80 dark:border-zinc-800/80 focus-within:border-zinc-600 focus-within:ring-1 focus-within:ring-zinc-600'
        }`}
      >
        {isRecording ? (
          <div
            role="region"
            aria-label="Perekaman suara aktif"
            className="flex-1 flex items-center justify-between"
          >
            <div className="flex items-center gap-3">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse shrink-0" />
              <span className="text-xs font-mono font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                <span>{formatRecordingDuration(recordingSeconds)}</span>
                <span className="text-rose-500/70 dark:text-rose-400/70 font-semibold">{' / 01:00'}</span>
              </span>
              {/* Equalizer bars */}
              <div className="flex items-center gap-1 h-4 px-1" aria-hidden="true">
                {[0.4, 0.9, 0.5, 1.0, 0.6].map((scale, idx) => (
                  <motion.span
                    key={idx}
                    animate={
                      shouldReduceMotion
                        ? { scaleY: scale }
                        : { scaleY: [scale, 1.0, 0.2, scale] }
                    }
                    transition={
                      shouldReduceMotion
                        ? { duration: 0 }
                        : {
                            repeat: Infinity,
                            repeatType: 'reverse',
                            duration: 0.25,
                            ease: 'easeInOut',
                          }
                    }
                    className="w-1 h-3.5 bg-rose-500 rounded-full origin-center"
                  />
                ))}
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                isIconOnly
                size="sm"
                variant="light"
                onPress={handleCancelRecording}
                aria-label="Batalkan rekaman"
                className="p-1 min-w-[38px] min-h-[38px] text-slate-400 hover:text-slate-900 dark:hover:text-white bg-transparent flex items-center justify-center rounded-xl"
              >
                <X className="w-4 h-4" />
              </Button>
              <Button
                isIconOnly
                size="sm"
                onPress={handleStopRecording}
                aria-label="Selesai dan kirim pesan suara"
                className="min-w-[38px] min-h-[38px] bg-rose-600 hover:bg-rose-500 text-white rounded-xl flex items-center justify-center shadow-md shadow-rose-600/20"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </Button>
            </div>
          </div>
        ) : (
          <>
            <Terminal className="w-4 h-4 text-emerald-500 shrink-0" />

            {/* Attached receipt chip preview */}
            {file && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs font-bold text-emerald-600 dark:text-emerald-400 shrink-0 max-w-[140px] sm:max-w-[200px] truncate">
                <span className="truncate">{file.name}</span>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  onPress={() => {
                    setFile(null);
                    if (fileInputRef.current) fileInputRef.current.value = '';
                  }}
                  aria-label="Hapus struk"
                  title="Hapus struk"
                  className="text-slate-400 hover:text-rose-500 ml-0.5 min-w-[38px] min-h-[38px] flex items-center justify-center p-1 bg-transparent"
                >
                  <X className="w-3.5 h-3.5" />
                </Button>
              </div>
            )}

            <input
              ref={textInputRef}
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isLoading}
              placeholder="Ketik mutasi, drop foto struk kasir, atau rekam suara..."
              className="bg-transparent flex-1 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 font-medium focus:outline-none min-w-0"
            />

            <div className="flex items-center gap-1 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                className="hidden"
              />

              <Button
                isIconOnly
                size="sm"
                variant="light"
                onPress={() => fileInputRef.current?.click()}
                isDisabled={isLoading}
                aria-label="Pilih struk belanja"
                title="Pilih struk belanja"
                className="p-1 min-w-[38px] min-h-[38px] text-slate-500 dark:text-slate-400 hover:text-emerald-500 bg-transparent rounded-xl flex items-center justify-center"
              >
                <Camera className="w-4 h-4" />
              </Button>

              <Button
                isIconOnly
                size="sm"
                variant="light"
                onPress={handleStartRecording}
                isDisabled={isLoading}
                aria-label="Rekam pesan suara"
                title="Rekam pesan suara"
                className="p-1 min-w-[38px] min-h-[38px] text-slate-500 dark:text-slate-400 hover:text-emerald-500 bg-transparent rounded-xl flex items-center justify-center"
              >
                <Mic className="w-4 h-4" />
              </Button>

              <Button
                isIconOnly
                size="sm"
                variant="light"
                onPress={submitPayload}
                isDisabled={isLoading || (!text.trim() && !file)}
                aria-label="Kirim mutasi"
                title="Kirim mutasi"
                className="p-1 min-w-[38px] min-h-[38px] text-emerald-500 hover:text-emerald-400 bg-transparent rounded-xl flex items-center justify-center"
              >
                {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              </Button>
              {isLoading ? (
                <Loader2 className="w-4 h-4 text-emerald-500 animate-spin ml-1" />
              ) : (
                <span className="hidden sm:inline-block px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-zinc-800 border border-slate-200/80 dark:border-zinc-800/80 text-[10px] text-slate-500 dark:text-slate-400 font-mono font-bold ml-1">
                  ↵ Enter
                </span>
              )}

              {onOpenChat && (
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  onPress={() => onOpenChat(text)}
                  aria-label="Buka Percakapan AI Copilot"
                  title="Buka Percakapan AI Copilot"
                  className="p-1 min-w-[38px] min-h-[38px] text-teal-600 dark:text-emerald-400 hover:bg-emerald-500/10 bg-transparent rounded-xl flex items-center justify-center ml-0.5"
                >
                  <Sparkles className="w-4 h-4" />
                </Button>
              )}
            </div>
          </>
        )}
      </div>

      {/* Suggestion Chips */}
      <div data-testid="quick-capture-suggestions" className="flex items-center gap-2 flex-wrap pt-2 px-1 text-xs">
        <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-zinc-500 select-none mr-0.5">
          COBA:
        </span>
        {[
          { label: 'Makan siang 25rb', icon: UtensilsCrossed, ariaLabel: 'Gunakan saran makan siang 25 ribu' },
          { label: 'Bensin 30rb', icon: Fuel, ariaLabel: 'Gunakan saran bensin 30 ribu' },
          { label: 'Bayar wifi 350rb', icon: Wifi, ariaLabel: 'Gunakan saran bayar wifi 350 ribu' },
          ...(onOpenChat
            ? [{ label: 'Tanya Copilot...', icon: Sparkles, ariaLabel: 'Buka percakapan dengan AI Copilot', isCopilot: true }]
            : []),
        ].map((chip) => {
          const Icon = chip.icon;
          return (
            <button
              key={chip.label}
              type="button"
              disabled={isLoading}
              onClick={() => {
                if ('isCopilot' in chip && chip.isCopilot) {
                  onOpenChat?.();
                } else {
                  setText(chip.label);
                  textInputRef.current?.focus();
                }
              }}
              aria-label={chip.ariaLabel}
              className="flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-xl bg-slate-100/90 dark:bg-zinc-900/70 hover:bg-slate-200 dark:hover:bg-zinc-800 border border-slate-200/80 dark:border-zinc-800/80 text-slate-700 dark:text-zinc-300 text-xs font-bold transition-all active:scale-[0.97] cursor-pointer select-none disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Icon className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span>{chip.label}</span>
            </button>
          );
        })}
      </div>

      {/* Floating Notification Toast */}
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            variants={TOAST_VARIANTS}
            initial="initial"
            animate="enter"
            exit="exit"
            className={`fixed bottom-20 md:bottom-6 right-6 z-50 p-4 rounded-2xl border-2 backdrop-blur-2xl flex items-start gap-3 shadow-2xl max-w-sm sm:max-w-md ${
              toastMessage.isError
                ? 'bg-white/95 dark:bg-[#141417] border-rose-500/40 text-rose-600 dark:text-rose-300 shadow-rose-500/10'
                : 'bg-white/95 dark:bg-[#141417] border-emerald-500/40 text-emerald-700 dark:text-emerald-300 shadow-emerald-900/10'
            }`}
          >
            {toastMessage.isError ? (
              <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
            )}
            <div className="flex-1 text-xs sm:text-sm">
              <p className="font-extrabold text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-0.5">
                {toastMessage.isError ? 'Gagal Memproses' : 'Hasil Konfirmasi AI'}
              </p>
              <p className="font-medium text-slate-800 dark:text-slate-100 whitespace-pre-line">
                {toastMessage.text}
                {onOpenChat && (
                  <button
                    type="button"
                    onClick={() => onOpenChat()}
                    className="underline ml-1.5 hover:text-emerald-300 font-extrabold cursor-pointer"
                  >
                    Buka Chat →
                  </button>
                )}
              </p>
            </div>
            {onDismissToast && (
              <Button
                isIconOnly
                size="sm"
                variant="light"
                onPress={onDismissToast}
                aria-label="Tutup notifikasi"
                className="text-slate-400 hover:text-slate-900 dark:hover:text-white p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 min-w-[38px] min-h-[38px] flex items-center justify-center bg-transparent"
              >
                <X className="w-4 h-4" />
              </Button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};