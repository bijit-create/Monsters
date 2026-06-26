export const MAX_PNG_BYTES = 80 * 1024;

export function pngDataUrlByteLength(dataUrl: string): number {
  const base64 = dataUrl.split(',')[1] ?? '';
  if (!base64) {
    return 0;
  }
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

function posterizeImageData(source: ImageData, levels: number): ImageData {
  const out = new ImageData(source.width, source.height);
  const src = source.data;
  const dst = out.data;
  const step = 255 / (levels - 1);
  for (let i = 0; i < src.length; i += 4) {
    dst[i] = Math.round(Math.round(src[i] / step) * step);
    dst[i + 1] = Math.round(Math.round(src[i + 1] / step) * step);
    dst[i + 2] = Math.round(Math.round(src[i + 2] / step) * step);
    dst[i + 3] = src[i + 3];
  }
  return out;
}

// Canvas only emits lossless full-color PNGs, so to shrink one without changing
// its dimensions or leaving the PNG format we reduce color variety (posterize)
// just enough for DEFLATE to bring it under the limit. Alpha is preserved so the
// transparent cutout stays intact.
export function compressPngUnderLimit(canvas: HTMLCanvasElement, maxBytes: number = MAX_PNG_BYTES): string {
  const baseUrl = canvas.toDataURL('image/png');
  if (pngDataUrlByteLength(baseUrl) <= maxBytes) {
    return baseUrl;
  }

  const context = canvas.getContext('2d');
  if (!context) {
    return baseUrl;
  }

  const original = context.getImageData(0, 0, canvas.width, canvas.height);
  const levelSteps = [64, 48, 32, 24, 16, 12, 10, 8, 6, 5, 4];
  let smallestUrl = baseUrl;
  let smallestBytes = pngDataUrlByteLength(baseUrl);

  for (const levels of levelSteps) {
    context.putImageData(posterizeImageData(original, levels), 0, 0);
    const candidateUrl = canvas.toDataURL('image/png');
    const candidateBytes = pngDataUrlByteLength(candidateUrl);

    if (candidateBytes < smallestBytes) {
      smallestBytes = candidateBytes;
      smallestUrl = candidateUrl;
    }

    if (candidateBytes <= maxBytes) {
      context.putImageData(original, 0, 0);
      return candidateUrl;
    }
  }

  // Could not reach the target; hand back the smallest version we produced.
  context.putImageData(original, 0, 0);
  return smallestUrl;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not load the image for compression.'));
    image.src = src;
  });
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the uploaded file.'));
    reader.readAsDataURL(file);
  });
}

export interface CompressedImage {
  name: string;
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
  dataUrl: string;
  changed: boolean;
}

// Re-compress an already-exported PNG back under the limit while keeping its
// original pixel dimensions untouched.
export async function compressPngFile(file: File, maxBytes: number = MAX_PNG_BYTES): Promise<CompressedImage> {
  const sourceUrl = await fileToDataUrl(file);
  const image = await loadImage(sourceUrl);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Could not prepare the canvas for compression.');
  }

  context.clearRect(0, 0, width, height);
  context.drawImage(image, 0, 0);

  const dataUrl = compressPngUnderLimit(canvas, maxBytes);
  const compressedBytes = pngDataUrlByteLength(dataUrl);

  return {
    name: file.name,
    originalBytes: file.size,
    compressedBytes,
    width,
    height,
    dataUrl,
    changed: compressedBytes < file.size,
  };
}
