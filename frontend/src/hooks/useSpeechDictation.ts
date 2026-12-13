import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Browser speech-to-text dictation for the web mic.
 *
 * The mic is dictation only: speech becomes text in the composer via the
 * Web Speech API, the user edits it, and it is sent as an ordinary text
 * message. No audio file is recorded or uploaded from the web UI.
 * (Voice *files* that arrive elsewhere, e.g. Telegram voice notes, still
 * go to an audio-capable model on the backend.)
 *
 * Language: the Web Speech API has no universal spoken-language
 * auto-detection, so dictation follows the user's own language: the app
 * document language when set, otherwise the browser's preferred
 * languages, falling back to id-ID.
 */

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike {
  error: string;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function speechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  const ctor = (w.SpeechRecognition || w.webkitSpeechRecognition) as
    | SpeechRecognitionCtor
    | undefined;
  return ctor ?? null;
}

export function isSpeechDictationSupported(): boolean {
  return speechRecognitionCtor() !== null;
}

/** User's dictation language: app locale, then browser, then id-ID. */
export function resolveDictationLanguage(
  docLang?: string | null,
  navLanguages?: readonly string[] | null,
  navLanguage?: string | null,
): string {
  const doc =
    docLang !== undefined
      ? docLang
      : typeof document !== 'undefined'
        ? document.documentElement.lang
        : null;
  if (doc && doc.trim()) return doc.trim();
  const langs =
    navLanguages !== undefined
      ? navLanguages
      : typeof navigator !== 'undefined'
        ? navigator.languages
        : null;
  if (langs) {
    for (const lang of langs) {
      if (lang && lang.trim()) return lang.trim();
    }
  }
  const single =
    navLanguage !== undefined
      ? navLanguage
      : typeof navigator !== 'undefined'
        ? navigator.language
        : null;
  if (single && single.trim()) return single.trim();
  return 'id-ID';
}

export const DICTATION_UNSUPPORTED_MESSAGE =
  'Browser ini tidak mendukung dikte suara. Silakan ketik pesan Anda, atau gunakan browser yang mendukung dikte (mis. Chrome).';
export const DICTATION_MIC_ERROR_MESSAGE =
  'Mikrofon tidak dapat diakses. Periksa izin mikrofon browser Anda, atau ketik pesan Anda.';

interface UseSpeechDictationOptions {
  /** Receives the full composer text (base + dictated) on every update. */
  onTranscript: (text: string) => void;
  onError?: (message: string) => void;
}

export function useSpeechDictation({ onTranscript, onError }: UseSpeechDictationOptions) {
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const baseTextRef = useRef('');
  const finalTextRef = useRef('');
  const cancelledRef = useRef(false);
  const callbacksRef = useRef({ onTranscript, onError });
  callbacksRef.current = { onTranscript, onError };

  const supported = isSpeechDictationSupported();

  const joinText = (dictated: string) => {
    const base = baseTextRef.current;
    if (!base) return dictated;
    if (!dictated) return base;
    return `${base.replace(/\s+$/, '')} ${dictated.replace(/^\s+/, '')}`;
  };

  const start = useCallback((baseText: string) => {
    const Ctor = speechRecognitionCtor();
    if (!Ctor) {
      callbacksRef.current.onError?.(DICTATION_UNSUPPORTED_MESSAGE);
      return false;
    }
    if (recognitionRef.current) return true;
    const recognition = new Ctor();
    recognition.lang = resolveDictationLanguage();
    recognition.continuous = true;
    recognition.interimResults = true;
    baseTextRef.current = baseText;
    finalTextRef.current = '';
    cancelledRef.current = false;

    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) {
          finalTextRef.current = finalTextRef.current
            ? `${finalTextRef.current.replace(/\s+$/, '')} ${transcript.trim()}`
            : transcript.trim();
        } else {
          interim += transcript;
        }
      }
      const dictated = interim
        ? `${finalTextRef.current} ${interim}`.trim()
        : finalTextRef.current;
      callbacksRef.current.onTranscript(joinText(dictated));
    };
    recognition.onerror = (event) => {
      if (event.error === 'aborted' || event.error === 'no-speech') return;
      callbacksRef.current.onError?.(
        event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? DICTATION_MIC_ERROR_MESSAGE
          : DICTATION_UNSUPPORTED_MESSAGE,
      );
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setListening(false);
      if (cancelledRef.current) {
        callbacksRef.current.onTranscript(baseTextRef.current);
      }
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      callbacksRef.current.onError?.(DICTATION_MIC_ERROR_MESSAGE);
      return false;
    }
    setListening(true);
    return true;
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    recognitionRef.current?.abort();
    if (!recognitionRef.current) {
      callbacksRef.current.onTranscript(baseTextRef.current);
    }
  }, []);

  useEffect(
    () => () => {
      cancelledRef.current = true;
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    },
    [],
  );

  return { supported, listening, start, stop, cancel };
}
