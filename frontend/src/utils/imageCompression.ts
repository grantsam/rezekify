/**
 * Downscales an image using native HTML5 Canvas so its longest side is at
 * most 1600px (aspect ratio preserved), encoded as JPEG quality 0.8.
 * Images already within the limit, non-images (including audio), and
 * zero-byte files are returned as the original file, unmodified.
 * Never rejects: any decode/canvas failure falls back to the original
 * file so the upload still goes through.
 */

const DECODE_TIMEOUT_MS = 3000;

export async function compressImage(
  file: File,
  maxDimension = 1600,
  quality = 0.8
): Promise<File> {
  if (!file.type.startsWith('image/') || file.size === 0) {
    return file;
  }

  if (typeof window === 'undefined' || typeof document === 'undefined' || !window.HTMLCanvasElement) {
    return file;
  }

  // ponytail: HTML5 2D Canvas. Ceiling: main-thread decode/encode. Upgrade to
  // OffscreenCanvas / Web Worker only if UI thread frame drop is measured.
  return new Promise((resolve) => {
    let url: string;
    try {
      url = URL.createObjectURL(file);
    } catch {
      resolve(file);
      return;
    }

    let settled = false;
    const finish = (result: File) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(result);
    };
    // A decode that neither loads nor errors must not hang the upload.
    const timer = setTimeout(() => finish(file), DECODE_TIMEOUT_MS);

    const img = new Image();

    img.onload = () => {
      try {
        const sourceWidth = img.naturalWidth || img.width;
        const sourceHeight = img.naturalHeight || img.height;
        if (!sourceWidth || !sourceHeight) {
          finish(file);
          return;
        }
        if (Math.max(sourceWidth, sourceHeight) <= maxDimension) {
          finish(file);
          return;
        }

        const scale = maxDimension / Math.max(sourceWidth, sourceHeight);
        const width = Math.max(1, Math.round(sourceWidth * scale));
        const height = Math.max(1, Math.round(sourceHeight * scale));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(file);
          return;
        }

        // JPEG has no alpha channel; flatten transparency onto white
        // instead of the default black.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              finish(file);
              return;
            }
            const baseName = file.name.replace(/\.[^/.]+$/, '') || 'receipt';
            finish(
              new File([blob], `${baseName}.jpg`, {
                type: 'image/jpeg',
                lastModified: file.lastModified,
              })
            );
          },
          'image/jpeg',
          quality
        );
      } catch {
        finish(file);
      }
    };

    img.onerror = () => finish(file);

    try {
      img.src = url;
    } catch {
      finish(file);
    }
  });
}
