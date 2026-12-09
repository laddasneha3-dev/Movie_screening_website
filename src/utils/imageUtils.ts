import jsQR from 'jsqr';

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

export async function fileToOptimizedDataUrl(
  file: File,
  options: { maxDimension?: number; preserveSharpness?: boolean } = {}
): Promise<string> {
  const { maxDimension = 1200, preserveSharpness = false } = options;
  const rawDataUrl = await readFileAsDataUrl(file);

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const encode = (dim: number, mime: string, quality?: number): string => {
        const scale = Math.min(1, dim / Math.max(img.width, img.height));
        const targetWidth = Math.max(1, Math.round(img.width * scale));
        const targetHeight = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return rawDataUrl;
        if (preserveSharpness) {
          ctx.imageSmoothingEnabled = false;
        }
        ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
        return quality !== undefined ? canvas.toDataURL(mime, quality) : canvas.toDataURL(mime);
      };

      if (preserveSharpness) {
        let out = encode(maxDimension, 'image/png');
        if (out.length > 680000) {
          out = encode(720, 'image/jpeg', 0.9);
        }
        resolve(out);
        return;
      }

      let out = encode(maxDimension, 'image/jpeg', 0.84);
      if (out.length > 620000) {
        out = encode(960, 'image/jpeg', 0.72);
      }
      if (out.length > 680000) {
        out = encode(720, 'image/jpeg', 0.62);
      }
      resolve(out);
    };
    img.onerror = () => reject(new Error('Invalid image file.'));
    img.src = rawDataUrl;
  });
}

export async function decodeQrFromImageFile(file: File): Promise<string | null> {
  const dataUrl = await readFileAsDataUrl(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: 'attemptBoth',
      });
      resolve(code ? code.data : null);
    };
    img.onerror = () => reject(new Error('Could not decode image.'));
    img.src = dataUrl;
  });
}
