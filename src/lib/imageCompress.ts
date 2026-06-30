import * as UPNG from 'upng-js';

export const MAX_PNG_BYTES = 80 * 1024;
const PNG_COLOR_COUNTS = [0, 256, 224, 192, 160, 128, 96, 80, 64, 48, 32];

export function pngDataUrlByteLength(dataUrl: string): number {
  const base64 = dataUrl.split(',')[1] ?? '';
  if (!base64) {
    return 0;
  }
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

function arrayBufferToPngDataUrl(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return `data:image/png;base64,${btoa(binary)}`;
}

function encodePng(imageData: ImageData, colors: number): { dataUrl: string; bytes: number } {
  const rgba = new Uint8Array(imageData.data);
  const buffer = UPNG.encode([rgba.buffer], imageData.width, imageData.height, colors);

  return {
    dataUrl: arrayBufferToPngDataUrl(buffer),
    bytes: buffer.byteLength,
  };
}

// Canvas emits large full-color PNGs. UPNG can first try a lossless re-encode,
// then use palette quantization, which keeps smooth artwork much cleaner than
// blunt RGB posterization while preserving alpha and pixel dimensions.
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
  let smallestUrl = baseUrl;
  let smallestBytes = pngDataUrlByteLength(baseUrl);

  for (const colors of PNG_COLOR_COUNTS) {
    const candidate = encodePng(original, colors);

    if (candidate.bytes < smallestBytes) {
      smallestBytes = candidate.bytes;
      smallestUrl = candidate.dataUrl;
    }

    if (candidate.bytes <= maxBytes) {
      return candidate.dataUrl;
    }
  }

  // Could not reach the target without going below the useful palette range.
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
