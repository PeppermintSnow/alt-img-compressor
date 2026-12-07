export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

export function largestPowerOfTwoLe(n: number): number {
  if (n < 2) return 2;
  let p = 1;
  while (p * 2 <= n) {
    p *= 2;
  }
  return p;
}

export async function fileToSquareGrayscale(
  file: File,
  targetSize: number
): Promise<Uint8Array> {
  if (!isPowerOfTwo(targetSize)) {
    throw new Error(`Target size must be a power of two, got ${targetSize}`);
  }

  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = targetSize;
  canvas.height = targetSize;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Could not initialize 2D canvas context");
  }

  // Fit-cover crop to square 2^k x 2^k
  const scale = Math.max(targetSize / bitmap.width, targetSize / bitmap.height);
  const sw = targetSize / scale;
  const sh = targetSize / scale;
  const sx = (bitmap.width - sw) / 2;
  const sy = (bitmap.height - sh) / 2;

  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, targetSize, targetSize);
  bitmap.close();

  const { data } = ctx.getImageData(0, 0, targetSize, targetSize);
  const gray = new Uint8Array(targetSize * targetSize);

  // Rec. 601 luminance -> 8-bit grayscale
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }

  return gray;
}

export async function fileToAutoSquareGrayscale(
  file: File
): Promise<{ gray: Uint8Array; size: number }> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  bitmap.close();

  const size = largestPowerOfTwoLe(side);
  const gray = await fileToSquareGrayscale(file, size);
  return { gray, size };
}

export function grayscaleToImageData(gray: Uint8Array, size: number): ImageData {
  const img = new ImageData(size, size);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const v = gray[i];
    img.data[p] = v;
    img.data[p + 1] = v;
    img.data[p + 2] = v;
    img.data[p + 3] = 255;
  }
  return img;
}
