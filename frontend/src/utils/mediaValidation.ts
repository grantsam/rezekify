import type { Dispatch, SetStateAction } from 'react';
import { compressImage } from './imageCompression';

export const ALLOWED_IMAGE_MIME_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];

export const MAX_UPLOAD_BYTES = 4_500_000;
export const MAX_RECORDING_SECONDS = 60;
export const MEDIA_CONSTRAINT_HINT = 'Maks. 4,5 MB · JPEG/PNG/WebP · Dikte suara maks. 60 dtk';

export const MEDIA_ERROR_MESSAGES = {
  UNSUPPORTED_IMAGE: 'Format file belum didukung. Gunakan gambar JPEG, PNG, atau WebP.',
  FILE_TOO_LARGE: 'Ukuran file melebihi batas maksimal 4,5 MB. Gunakan file yang lebih kecil.',
  MIC_UNAVAILABLE:
    'Akses mikrofon ditolak atau tidak tersedia. Izinkan mikrofon di pengaturan browser lalu coba lagi.',
} as const;

export function formatRecordingDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function resolveSupportedAudioMimeType(): string {
  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    if (MediaRecorder.isTypeSupported('audio/webm')) return 'audio/webm';
    if (MediaRecorder.isTypeSupported('audio/ogg')) return 'audio/ogg';
    if (MediaRecorder.isTypeSupported('audio/mp4')) return 'audio/mp4';
  }
  return 'audio/webm';
}

export async function validateAndCompressReceiptFile(
  selectedFile: File | null,
  callbacks: {
    setError: (message: string | null) => void;
    setFile: Dispatch<SetStateAction<File | null>>;
    clearInput: () => void;
  }
): Promise<void> {
  if (!selectedFile) return;
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(selectedFile.type)) {
    callbacks.setError(MEDIA_ERROR_MESSAGES.UNSUPPORTED_IMAGE);
    callbacks.clearInput();
    return;
  }

  callbacks.setError(null);
  const attachedSynchronously = selectedFile.size <= MAX_UPLOAD_BYTES;
  if (attachedSynchronously) {
    callbacks.setFile(selectedFile);
  }

  let finalFile = selectedFile;
  try {
    finalFile = await compressImage(selectedFile);
  } catch {
    // Retain original file on compression error
  }

  if (finalFile.size > MAX_UPLOAD_BYTES) {
    callbacks.setError(MEDIA_ERROR_MESSAGES.FILE_TOO_LARGE);
    callbacks.setFile(null);
    callbacks.clearInput();
    return;
  }

  callbacks.setFile((current) => {
    if (attachedSynchronously) {
      return current === selectedFile ? finalFile : current;
    }
    return finalFile;
  });
}

/** Encodes mono Float32 samples as a 16-bit PCM WAV blob. */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i += 1) view.setUint8(offset + i, tag.charCodeAt(i));
  };
  writeTag(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeTag(8, 'WAVE');
  writeTag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 32768 : clamped * 32767, true);
  });
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Converts a MediaRecorder blob (webm/opus in Chrome, mp4 in Safari) to
 * 16 kHz mono WAV. Multimodal chat providers reject webm input_audio, so
 * recordings are normalised client-side. Falls back to the original blob
 * when decoding is unavailable (transcription providers accept webm).
 */
export async function convertAudioBlobToWav(blob: Blob): Promise<Blob> {
  if (blob.type.includes('wav')) return blob;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const targetRate = 16000;
    const frames = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new OfflineAudioContext(1, frames, targetRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    await ctx.close();
    return encodeWavPcm16(rendered.getChannelData(0), targetRate);
  } catch {
    return blob;
  }
}
