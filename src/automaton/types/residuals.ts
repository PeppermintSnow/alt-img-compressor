export const zigzagEncodeValue = (value: number): number => {
  return value >= 0 ? value * 2 : (-value * 2) - 1;
};

export const zigzagDecodeValue = (zigzag: number): number => {
  return (zigzag >>> 1) ^ -(zigzag & 1);
};

export const residualsToUint8 = (residuals: Int16Array): Uint8Array => {
  const out = new Uint8Array(residuals.length);
  for (let i = 0; i < residuals.length; i++) {
    const v = residuals[i]!;
    const encoded = zigzagEncodeValue(v);
    if (encoded > 255) {
      throw new Error(
        `Residual ${v} (zigzag ${encoded}) exceeds Uint8Array max (255)`
      );
    }
    out[i] = encoded;
  }
  return out;
};

export const uint8ToResiduals = (bytes: Uint8Array): Int16Array => {
  const out = new Int16Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = zigzagDecodeValue(bytes[i]!);
  }
  return out;
};
