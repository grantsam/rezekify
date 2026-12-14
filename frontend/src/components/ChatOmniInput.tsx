import React, { useState, useRef, useEffect } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Camera, Images, Mic, Square, X, Loader2, Send, Cpu, ChevronDown, AlertCircle } from 'lucide-react';
import { Dropdown, DropdownTrigger, DropdownMenu, DropdownItem, Button } from '@heroui/react';
import { AvailableAIModel } from '../types/api';
import {
  MEDIA_CONSTRAINT_HINT,
  formatRecordingDuration,
  validateAndCompressReceiptFile,
} from '../utils/mediaValidation';
import { useSpeechDictation } from '../hooks/useSpeechDictation';

export function getModelOptionKey(option: AvailableAIModel): string {
  if (option.source === 'SYSTEM') {
    if (option.shared_model_id) {
      return `SYSTEM:${option.shared_model_id}`;
    }
    if (!option.model || option.model === 'auto' || option.model === 'gemini-2.5-flash') {
      return 'SYSTEM:__auto__';
    }
    return `SYSTEM:${option.model}`;
  }
  return `${option.source}:${option.profile_id || 'system'}:${option.model}`;
}

function formatModelDisplayLabel(option: AvailableAIModel): string {
  if (option.source === 'SYSTEM') {
    return option.label
      ? option.label.replace(/^Shared Platform/i, 'Model Bawaan Platform')
      : 'Model Bawaan Platform: Auto (Rotasi Otomatis)';
  }
  return option.label;
}

const CAPABILITY_LABELS: Record<string, string> = {
  text: 'Teks',
  vision: 'Visi',
  audio: 'Suara',
};

function formatModelDescription(option: AvailableAIModel): string {
  if (option.source !== 'SYSTEM') {
    return option.profile_name;
  }
  const caps = (option.capabilities || [])
    .map((cap) => CAPABILITY_LABELS[cap] || cap)
    .filter(Boolean);
  if (option.model === 'muse') {
    return `Agen Muse khusus pameran · ${caps.length > 0 ? caps.join('/') : 'Teks/Visi'}`;
  }
  if (!option.shared_model_id) {
    return 'Rotasi key & model otomatis';
  }
  return caps.length > 0 ? `${option.profile_name} · ${caps.join(', ')}` : option.profile_name;
}

export interface ChatOmniInputProps {
  onSubmit: (text: string, file: File | null) => Promise<void | boolean> | void | boolean;
  isLoading?: boolean;
  placeholder?: string;
  initialPrompt?: string;
  availableModels?: AvailableAIModel[];
  activeModelKey?: string;
  activeModelLabel?: string;
  isSwitchingModel?: boolean;
  onSelectModel?: (option: AvailableAIModel) => void;
}

export const ChatOmniInput: React.FC<ChatOmniInputProps> = ({
  onSubmit,
  isLoading = false,
  placeholder,
  initialPrompt,
  availableModels,
  activeModelKey,
  activeModelLabel,
  isSwitchingModel = false,
  onSelectModel,
}) => {
  const [text, setText] = useState<string>(initialPrompt || '');
  const [file, setFile] = useState<File | null>(null);
  const [recordingSeconds, setRecordingSeconds] = useState<number>(0);
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [inputError, setInputError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const shouldReduceMotion = useReducedMotion();
  // Mic web = dikte STT browser: suara menjadi teks di composer, bukan
  // file audio. Pengguna mengedit lalu mengirim sebagai teks biasa.
  const dictation = useSpeechDictation({
    onTranscript: setText,
    onError: setInputError,
  });
  const isRecording = dictation.listening;

  // Sync a newly selected prompt into the input. An empty prompt (parent
  // clearing it after submit) must not wipe a draft typed while waiting.
  useEffect(() => {
    if (initialPrompt) {
      setText(initialPrompt);
    }
  }, [initialPrompt]);

  // Auto-resize textarea height between 44px and 160px
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      const scrollHeight = textareaRef.current.scrollHeight;
      const targetHeight = Math.min(Math.max(scrollHeight, 44), 160);
      textareaRef.current.style.height = `${targetHeight}px`;
    }
  }, [text]);

  useEffect(() => {
    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    };
  }, []);

  // Dictation timer: auto-stop after 60s like the old recorder cap.
  useEffect(() => {
    if (!isRecording) {
      setRecordingSeconds(0);
      return;
    }
    setRecordingSeconds(0);
    timerIntervalRef.current = setInterval(() => {
      setRecordingSeconds((prev) => {
        if (prev >= 60) {
          dictation.stop();
          return 60;
        }
        return prev + 1;
      });
    }, 1000);
    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRecording]);

  const handleFileUpdate: React.Dispatch<React.SetStateAction<File | null>> = setFile;

  const clearImageInputs = () => {
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    if (galleryInputRef.current) galleryInputRef.current.value = '';
  };

  const handleFileChange = (selectedFile: File | null) =>
    validateAndCompressReceiptFile(selectedFile, {
      setError: setInputError,
      setFile: handleFileUpdate,
      clearInput: clearImageInputs,
    });

  const handleRemoveFile = () => {
    setFile(null);
    clearImageInputs();
  };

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

  const handleSubmit = async () => {
    const trimmed = text.trim();
    // Tahan kirim saat satu pesan masih diproses: tidak ada antrean otomatis,
    // sehingga tidak ada kirim ganda / transaksi dobel. Draft berikutnya
    // tetap bisa diketik dan dikirim manual setelah balasan tiba.
    if ((!trimmed && !file) || isLoading) return;

    const submittedText = text;
    const submittedFile = file;

    // Kosongkan draft seketika (pesan user sudah muncul optimistis di daftar)
    // agar chatbox tidak terasa freeze menunggu balasan.
    setText('');
    setFile(null);
    clearImageInputs();
    if (textareaRef.current) {
      textareaRef.current.style.height = '44px';
    }

    const restoreDraft = () => {
      // Pulihkan hanya bila belum ada draft/lampiran baru, jangan menimpa ketikan berikutnya.
      setText((prev) => prev || submittedText);
      if (submittedFile) {
        setFile((prev) => prev ?? submittedFile);
      }
    };

    try {
      const result = await onSubmit(trimmed, submittedFile);
      if ((result as unknown) === false) {
        restoreDraft();
      }
    } catch {
      restoreDraft();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleStartRecording = () => {
    setInputError(null);
    dictation.start(text);
  };

  const handleStopRecording = () => dictation.stop();

  const handleCancelRecording = () => dictation.cancel();

  const isSubmitDisabled = isLoading || (!text.trim() && !file);

  return (
    <div
      data-testid="chat-omni-input-container"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`relative w-full rounded-2xl border transition-all duration-200 select-none ${
        isDraggingOver
          ? 'border-emerald-500 bg-emerald-500/10 ring-2 ring-emerald-500/20'
          : isRecording
          ? 'border-rose-500/50 bg-rose-500/10'
          : 'border-slate-200/80 dark:border-zinc-800/80 bg-white/90 dark:bg-[#141417] backdrop-blur-xl focus-within:border-zinc-600 focus-within:ring-1 focus-within:ring-zinc-600 shadow-lg shadow-black/5'
      }`}
    >
      {/* Inline validation error banner */}
      {inputError && (
        <div
          role="alert"
          className="mx-2.5 mt-2.5 px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
            <span>{inputError}</span>
          </div>
          <button
            type="button"
            onClick={() => setInputError(null)}
            aria-label="Tutup pesan kesalahan"
            className="text-rose-700 dark:text-rose-300 hover:text-rose-900 dark:hover:text-white min-w-[38px] min-h-[38px] inline-flex items-center justify-center p-1.5 rounded-xl shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Voice recording state view */}
      {isRecording ? (
        <div
          role="region"
          aria-label="Dikte suara aktif"
          className="flex items-center justify-between p-3 min-h-[56px]"
        >
          <div className="flex items-center gap-3">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse shrink-0" />
            <span className="text-xs font-mono font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
              {formatRecordingDuration(recordingSeconds)} / 01:00
            </span>
            {/* Visualizer bars */}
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

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancelRecording}
              aria-label="Batalkan dikte"
              className="min-w-[38px] min-h-[38px] p-2 inline-flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 active:scale-95 transition-all"
            >
              <X className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleStopRecording}
              aria-label="Selesai dikte"
              className="min-w-[38px] min-h-[38px] px-3.5 py-1.5 inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-xs shadow-md shadow-rose-600/20 transition-all"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Selesai</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col p-2.5 sm:p-3 gap-2 text-left">
          {/* Attached receipt / image chip preview */}
          {file && (
            <div className="flex flex-wrap items-center gap-2">
              {file && (
                <div className="flex items-center gap-1.5 self-start px-2.5 py-0.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                  <span className="max-w-[240px] truncate">{file.name}</span>
                  <button
                    type="button"
                    onClick={handleRemoveFile}
                    aria-label="Hapus lampiran"
                    className="p-1.5 min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-400 hover:text-rose-600 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Auto-growing Textarea */}
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-busy={isLoading}
            placeholder={placeholder || 'Tanya atau catat keuangan Anda...'}
            aria-label="Pesan chat keuangan"
            className="w-full bg-transparent text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-600 dark:placeholder:text-slate-400 font-medium focus:outline-none resize-none min-h-[44px] max-h-[160px] py-1.5 px-2 overflow-y-auto leading-relaxed"
          />

          {/* Bottom actions toolbar */}
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/80 dark:border-zinc-800/80">
            <div className="flex items-center gap-1 min-w-0 flex-1">
              <input
                ref={cameraInputRef}
                data-testid="receipt-camera-input"
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                className="hidden"
              />
              <input
                ref={galleryInputRef}
                data-testid="receipt-gallery-input"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={isLoading}
                aria-label="Ambil foto"
                title="Ambil foto struk dengan kamera"
                className="min-w-[38px] min-h-[38px] p-2 inline-flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-400 hover:text-emerald-600 hover:bg-emerald-500/10 active:scale-95 transition-all disabled:opacity-50 disabled:pointer-events-none shrink-0"
              >
                <Camera className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                disabled={isLoading}
                aria-label="Pilih dari galeri"
                title="Pilih struk atau gambar dari galeri (JPEG, PNG, WebP)"
                className="min-w-[38px] min-h-[38px] p-2 inline-flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-400 hover:text-emerald-600 hover:bg-emerald-500/10 active:scale-95 transition-all disabled:opacity-50 disabled:pointer-events-none shrink-0"
              >
                <Images className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={handleStartRecording}
                disabled={isLoading}
                aria-label="Mulai dikte suara"
                title="Dikte suara menjadi teks"
                className="min-w-[38px] min-h-[38px] p-2 inline-flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-400 hover:text-emerald-600 hover:bg-emerald-500/10 active:scale-95 transition-all disabled:opacity-50 disabled:pointer-events-none shrink-0"
              >
                <Mic className="w-4 h-4" />
              </button>

              {availableModels && availableModels.length > 0 && onSelectModel && (
                <Dropdown placement="top-start">
                  <DropdownTrigger>
                    <Button
                      size="sm"
                      variant="flat"
                      isDisabled={isLoading || isSwitchingModel}
                      aria-label="Pilih model AI"
                      data-testid="in-chat-model-selector"
                      startContent={<Cpu className="w-3.5 h-3.5 shrink-0 text-teal-600 dark:text-teal-400" />}
                      endContent={<ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-600 dark:text-zinc-400" />}
                      className="min-h-[38px] h-9 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-slate-200/80 dark:border-zinc-800 text-slate-800 dark:text-zinc-100 text-xs font-semibold max-w-[160px] sm:max-w-[360px]"
                    >
                      <span className="truncate">
                        {isSwitchingModel
                          ? 'Mengganti...'
                          : (activeModelLabel || formatModelDisplayLabel(availableModels[0]))}
                      </span>
                    </Button>
                  </DropdownTrigger>
                  <DropdownMenu
                    aria-label="Daftar model AI tersedia"
                    selectionMode="single"
                    selectedKeys={activeModelKey ? new Set([activeModelKey]) : new Set()}
                    onAction={(key) => {
                      const selected = availableModels.find(
                        (opt) => getModelOptionKey(opt) === String(key)
                      );
                      if (selected) {
                        onSelectModel(selected);
                      }
                    }}
                    className="max-w-[300px]"
                  >
                    {availableModels.map((opt) => {
                      const displayLabel = formatModelDisplayLabel(opt);
                      return (
                        <DropdownItem
                          key={getModelOptionKey(opt)}
                          textValue={displayLabel}
                          description={formatModelDescription(opt)}
                        >
                          {displayLabel}
                        </DropdownItem>
                      );
                    })}
                  </DropdownMenu>
                </Dropdown>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={isSubmitDisabled}
              aria-label="Kirim pesan"
              title="Kirim pesan (Enter, Shift+Enter untuk baris baru)"
              className="min-w-[38px] min-h-[38px] p-2 inline-flex items-center justify-center rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-extrabold active:scale-95 transition-all shadow-md shadow-emerald-900/20 disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
            >
              {isLoading ? (
                <Loader2 className="w-4 h-4 animate-spin text-white" />
              ) : (
                <Send className="w-4 h-4" />
              )}
            </button>
          </div>

          {isLoading ? (
            <p role="status" className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium px-2">
              Mengirim pesan Anda... Anda tetap dapat mengetik draft berikutnya.
            </p>
          ) : (
            <p className="text-[11px] text-slate-600 dark:text-zinc-400 font-medium px-2">
              {MEDIA_CONSTRAINT_HINT}
            </p>
          )}
        </div>
      )}
    </div>
  );
};