import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { compressImage } from '../utils/imageCompression';

function stubImage(width: number, height: number, mode: 'load' | 'error' | 'hang' = 'load') {
  class MockImage {
    width = width;
    height = height;
    naturalWidth = width;
    naturalHeight = height;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    private _src = '';
    set src(val: string) {
      this._src = val;
      if (mode === 'hang') return;
      setTimeout(() => {
        if (mode === 'error') this.onerror?.();
        else this.onload?.();
      }, 0);
    }
    get src() {
      return this._src;
    }
  }
  vi.stubGlobal('Image', MockImage);
}

function stubCanvas(blobSize = 20000) {
  const ctx = {
    fillStyle: '',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as any);
  const toBlob = vi
    .spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementation((callback, type) => {
      callback(new Blob([new ArrayBuffer(blobSize)], { type: type || 'image/jpeg' }));
    });
  return { ctx, toBlob };
}

describe('imageCompression utility', () => {
  beforeEach(() => {
    window.URL.createObjectURL = vi.fn(() => 'blob:mock-preview-url');
    window.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('downscales a large landscape image to 1600px longest side as JPEG quality 0.8 by default', async () => {
    const originalFile = new File([new ArrayBuffer(100000)], 'huge_landscape.png', {
      type: 'image/png',
    });
    stubImage(3200, 1800);
    const { ctx, toBlob } = stubCanvas();

    const compressed = await compressImage(originalFile);

    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1600, 900);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.8);
    expect(compressed).not.toBe(originalFile);
    expect(compressed.name).toBe('huge_landscape.jpg');
    expect(compressed.type).toBe('image/jpeg');
    expect(compressed.size).toBe(20000);
    expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-preview-url');
  });

  it('downscales a large portrait image to 1600px longest side keeping aspect ratio', async () => {
    const originalFile = new File([new ArrayBuffer(120000)], 'tall_receipt.webp', {
      type: 'image/webp',
    });
    stubImage(1800, 3600);
    const { ctx, toBlob } = stubCanvas(30000);

    const compressed = await compressImage(originalFile);

    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 800, 1600);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.8);
    expect(compressed.name).toBe('tall_receipt.jpg');
    expect(compressed.type).toBe('image/jpeg');
  });

  it('returns a small image as the original file reference without re-encoding', async () => {
    const smallFile = new File([new ArrayBuffer(50000)], 'small.jpg', { type: 'image/jpeg' });
    stubImage(800, 600);
    const { ctx, toBlob } = stubCanvas();

    const result = await compressImage(smallFile);

    expect(result).toBe(smallFile);
    expect(ctx.drawImage).not.toHaveBeenCalled();
    expect(toBlob).not.toHaveBeenCalled();
  });

  it('returns an image exactly at the 1600px limit as the original file reference', async () => {
    const file = new File([new ArrayBuffer(50000)], 'exact.png', { type: 'image/png' });
    stubImage(1600, 1200);
    const { toBlob } = stubCanvas();

    const result = await compressImage(file);

    expect(result).toBe(file);
    expect(toBlob).not.toHaveBeenCalled();
  });

  it('returns audio files as the original file reference', async () => {
    const audioFile = new File(['voice-bytes'], 'voice-note.webm', { type: 'audio/webm' });
    const result = await compressImage(audioFile);
    expect(result).toBe(audioFile);
    expect(window.URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('returns non-image and 0-byte files as the original file reference', async () => {
    const pdfFile = new File(['%PDF-1.4 dummy'], 'document.pdf', { type: 'application/pdf' });
    expect(await compressImage(pdfFile)).toBe(pdfFile);

    const emptyFile = new File([], 'empty.jpg', { type: 'image/jpeg' });
    expect(await compressImage(emptyFile)).toBe(emptyFile);
  });

  it('falls back to the original file when the image fails to decode', async () => {
    const brokenFile = new File(['not an image content'], 'corrupted.jpg', { type: 'image/jpeg' });
    stubImage(3200, 2400, 'error');

    const result = await compressImage(brokenFile);

    expect(result).toBe(brokenFile);
    expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-preview-url');
  });

  it('falls back to the original file when canvas 2D context is unavailable', async () => {
    const file = new File([new ArrayBuffer(100000)], 'large.png', { type: 'image/png' });
    stubImage(3200, 2400);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    const result = await compressImage(file);

    expect(result).toBe(file);
  });

  it('falls back to the original file when canvas encoding yields no blob', async () => {
    const file = new File([new ArrayBuffer(100000)], 'large.png', { type: 'image/png' });
    stubImage(3200, 2400);
    stubCanvas();
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      callback(null);
    });

    const result = await compressImage(file);

    expect(result).toBe(file);
  });

  it('falls back to the original file when createObjectURL throws', async () => {
    const file = new File([new ArrayBuffer(100000)], 'large.jpg', { type: 'image/jpeg' });
    window.URL.createObjectURL = vi.fn(() => {
      throw new Error('no object URLs');
    });

    const result = await compressImage(file);

    expect(result).toBe(file);
  });

  it('falls back to the original file when decoding never completes', async () => {
    vi.useFakeTimers();
    const file = new File([new ArrayBuffer(100000)], 'hang.jpg', { type: 'image/jpeg' });
    stubImage(3200, 2400, 'hang');

    const pending = compressImage(file);
    await vi.advanceTimersByTimeAsync(3000);

    await expect(pending).resolves.toBe(file);
  });
});
