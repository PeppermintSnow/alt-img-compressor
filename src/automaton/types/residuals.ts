export const zigzagEncodeValue = (value: number): number => {
  return value >= 0 ? value * 2 : -value * 2 - 1;
};

export const zigzagDecodeValue = (zigzag: number): number => {
  return (zigzag >>> 1) ^ -(zigzag & 1);
};

// Encodes Int16 residuals -> zigzag -> variable-length Uint8Array bytes (no 255 cap)
export const residualsToUint8 = (residuals: Int16Array): Uint8Array => {
  const bytes: number[] = [];

  for (let i = 0; i < residuals.length; i++) {
    let n = zigzagEncodeValue(residuals[i]!);
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`Invalid zigzag value ${n} for residual ${residuals[i]}`);
    }

    while (n >= 0x80) {
      bytes.push((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    bytes.push(n);
  }

  return Uint8Array.from(bytes);
};

// Decodes variable-length Uint8Array bytes -> zigzag -> Int16Array residuals
export const uint8ToResiduals = (bytes: Uint8Array): Int16Array => {
  const values: number[] = [];
  let i = 0;

  while (i < bytes.length) {
    let zigzag = 0;
    let shift = 0;

    while (i < bytes.length) {
      const b = bytes[i++]!;
      zigzag += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }

    values.push(zigzagDecodeValue(zigzag));
  }

  return Int16Array.from(values);
};
