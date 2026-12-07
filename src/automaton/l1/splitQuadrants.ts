export const splitQuadrants = (pixels: Uint8Array): Uint8Array[] => {
  const n = Math.sqrt(pixels.length);
  if (!Number.isInteger(n) || n < 2 || n % 2 !== 0) {
    throw new Error(`Expected a square buffer, got length ${pixels.length}`);
  }

  const half = n / 2;
  const quadSize = half * half;

  // read TR, TL, BL, BR in order
  const q: Uint8Array[] = [
    new Uint8Array(quadSize),
    new Uint8Array(quadSize),
    new Uint8Array(quadSize),
    new Uint8Array(quadSize),
  ];

  let trIdx = 0;
  let tlIdx = 0;
  let blIdx = 0;
  let brIdx = 0;

  // top half
  for (let i = 0; i < half; i++) {
    for (let j = half; j < n; j++) q[0]![trIdx++] = pixels[i * n + j]!;
    for (let j = 0; j < half; j++) q[1]![tlIdx++] = pixels[i * n + j]!;
  }

  // bottom half
  for (let i = half; i < n; i++) {
    for (let j = 0; j < half; j++) q[2]![blIdx++] = pixels[i * n + j]!;
    for (let j = half; j < n; j++) q[3]![brIdx++] = pixels[i * n + j]!;
  }

  return q;
};
