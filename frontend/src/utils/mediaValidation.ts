import type { Dispatch, SetStateAction } from 'react';
import { compressImage } from './imageCompression';

export const ALLOWED_IMAGE_MIME_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];

export const MAX_UPLOAD_BYTES = 4_500_000;
export const MAX_RECORDING_SECONDS = 60;
export const MEDIA_CONSTRAINT_HINT = 'Maks. 4,5 MB · JPEG/PNG/WebP · Suara maks. 60 dtk';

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
