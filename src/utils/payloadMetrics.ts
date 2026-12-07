import type { EncodedPayload, FseStream } from "@/automaton/encode";

export interface StreamSummary {
  key: keyof Omit<EncodedPayload, "size">;
  label: string;
  encodedBytes: number;
  encodedBits: number;
  distinctSymbols: number;
  totalPayload: number;
}

export interface CompressionSummary {
  size: number;
  pixelCount: number;
  rawBits: number;
  totalEncodedBits: number;
  totalEncodedBytes: number;
  compressionRatio: number;
  bitsPerPixel: number;
  streams: StreamSummary[];
}

function getStreamByteLength(stream: FseStream): number {
  const enc = stream.encoded as unknown as Record<string, unknown>;
  for (const val of Object.values(enc)) {
    if (val instanceof Uint8Array) return val.byteLength;
    if (ArrayBuffer.isView(val)) return val.byteLength;
  }
  return 0;
}

export function summarizePayload(payload: EncodedPayload): CompressionSummary {
  const defs: Array<{ key: keyof Omit<EncodedPayload, "size">; label: string }> = [
    { key: "structure", label: "Structure (L1 symbols)" },
    { key: "colors", label: "Colors" },
    { key: "residuals", label: "Residuals" },
    { key: "deferredPixels", label: "Deferred pixels (L2 FSE)" },
  ];

  const streams: StreamSummary[] = defs.map(({ key, label }) => {
    const fse = payload[key];
    const encodedBytes = getStreamByteLength(fse);
    const encodedBits = encodedBytes * 8;
    return {
      key,
      label,
      encodedBytes,
      encodedBits,
      distinctSymbols: fse.table.entries.length,
      totalPayload: fse.table.totalPayload,
    };
  });

  const pixelCount = payload.size * payload.size;
  const rawBits = pixelCount * 8;
  const totalEncodedBytes = streams.reduce((acc, s) => acc + s.encodedBytes, 0);
  const totalEncodedBits = totalEncodedBytes * 8;
  const compressionRatio = totalEncodedBits > 0 ? rawBits / totalEncodedBits : 0;
  const bitsPerPixel = pixelCount > 0 ? totalEncodedBits / pixelCount : 0;

  return {
    size: payload.size,
    pixelCount,
    rawBits,
    totalEncodedBits,
    totalEncodedBytes,
    compressionRatio,
    bitsPerPixel,
    streams,
  };
}

export function serializePayload(payload: EncodedPayload): string {
  return JSON.stringify(
    payload,
    (_k, v) => {
      if (typeof v === "bigint") return `${v.toString()}n`;
      if (v instanceof Uint8Array) return { __uint8: Array.from(v) };
      return v;
    },
    2
  );
}
