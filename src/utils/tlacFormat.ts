import type { EncodedPayload, FseStream } from "@/automaton/encode";
import type { FrequencyTable } from "@/automaton/l2/tables";

export interface TlacHeader {
  magic: "TLAC";
  version: 1;
  size: number;
  k: number;
  stackCap: number;
  threshold: number;
  deferredPixelCount: number;
  finalAnsState: number;
  encodedBytes: number;
}

export interface TlacFile {
  header: TlacHeader;
  payload: EncodedPayload;
}

const MAGIC_0 = 0x54; // 'T'
const MAGIC_1 = 0x4c; // 'L'
const MAGIC_2 = 0x41; // 'A'
const MAGIC_3 = 0x43; // 'C'
const VERSION = 1;
const HEADER_BYTES = 24;

function totalStreamBytes(payload: EncodedPayload): number {
  const streams: FseStream[] = [
    payload.structure,
    payload.colors,
    payload.residuals,
    payload.deferredPixels,
  ];
  return streams.reduce((sum, s) => sum + s.encoded.bytes.byteLength, 0);
}

export function buildTlacFile(
  payload: EncodedPayload,
  params: { maxDepth: number; threshold: number }
): TlacFile {
  const k = Math.round(Math.log2(payload.size));
  return {
    header: {
      magic: "TLAC",
      version: VERSION,
      size: payload.size,
      k,
      stackCap: params.maxDepth,
      threshold: params.threshold,
      deferredPixelCount: payload.deferredPixels.encoded.symbolCount,
      finalAnsState: payload.deferredPixels.encoded.finalState,
      encodedBytes: totalStreamBytes(payload),
    },
    payload,
  };
}

function streamBinarySize(stream: FseStream): number {
  // 4 (totalPayload) + 1 (R) + 4 (L) + 4 (finalState) + 4 (symbolCount) + 2 (entryCount) + 4 (byteLength)
  const metaSize = 4 + 1 + 4 + 4 + 4 + 2 + 4;
  const entriesSize = stream.table.entries.length * (2 + 4);
  return metaSize + entriesSize + stream.encoded.bytes.byteLength;
}

export function serializeTlac(
  payload: EncodedPayload,
  params: { maxDepth: number; threshold: number }
): Uint8Array {
  const tlac = buildTlacFile(payload, params);
  const streams: FseStream[] = [
    payload.structure,
    payload.colors,
    payload.residuals,
    payload.deferredPixels,
  ];

  const totalSize =
    HEADER_BYTES + streams.reduce((acc, st) => acc + streamBinarySize(st), 0);

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let pos = 0;

  // Header (24 bytes)
  out[pos++] = MAGIC_0;
  out[pos++] = MAGIC_1;
  out[pos++] = MAGIC_2;
  out[pos++] = MAGIC_3;
  view.setUint16(pos, tlac.header.version, true);
  pos += 2;
  view.setUint16(pos, tlac.header.size, true);
  pos += 2;
  out[pos++] = tlac.header.stackCap & 0xff;
  out[pos++] = tlac.header.threshold & 0xff;
  view.setUint16(pos, 0, true);
  pos += 2;
  view.setUint32(pos, tlac.header.deferredPixelCount, true);
  pos += 4;
  view.setUint32(pos, tlac.header.finalAnsState, true);
  pos += 4;
  view.setUint32(pos, tlac.header.encodedBytes, true);
  pos += 4;

  // Streams
  for (const stream of streams) {
    view.setUint32(pos, stream.table.totalPayload, true);
    pos += 4;
    out[pos++] = stream.table.R & 0xff;
    view.setUint32(pos, stream.table.L, true);
    pos += 4;
    view.setUint32(pos, stream.encoded.finalState, true);
    pos += 4;
    view.setUint32(pos, stream.encoded.symbolCount, true);
    pos += 4;

    const entries = stream.table.entries;
    view.setUint16(pos, entries.length, true);
    pos += 2;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      view.setUint16(pos, entry.symbol, true);
      pos += 2;
      view.setUint32(pos, entry.frequency, true);
      pos += 4;
    }

    const bytes = stream.encoded.bytes;
    view.setUint32(pos, bytes.byteLength, true);
    pos += 4;
    out.set(bytes, pos);
    pos += bytes.byteLength;
  }

  return out;
}

export function parseTlac(input: Uint8Array | ArrayBuffer): TlacFile {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < HEADER_BYTES) {
    throw new Error("Invalid .tlac file: shorter than 24-byte header");
  }

  if (
    bytes[0] !== MAGIC_0 ||
    bytes[1] !== MAGIC_1 ||
    bytes[2] !== MAGIC_2 ||
    bytes[3] !== MAGIC_3
  ) {
    throw new Error("Invalid .tlac file: bad TLAC magic bytes");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 4;

  const version = view.getUint16(pos, true);
  pos += 2;
  if (version !== VERSION) {
    throw new Error(`Unsupported .tlac version: ${version}`);
  }

  const size = view.getUint16(pos, true);
  pos += 2;
  const stackCap = bytes[pos++]!;
  const threshold = bytes[pos++]!;
  pos += 2; // reserved

  const deferredPixelCount = view.getUint32(pos, true);
  pos += 4;
  const finalAnsState = view.getUint32(pos, true);
  pos += 4;
  const encodedBytes = view.getUint32(pos, true);
  pos += 4;

  const readStream = (name: string): FseStream => {
    if (pos + 23 > bytes.byteLength) {
      throw new Error(`Invalid .tlac file: truncated ${name} stream header`);
    }

    const totalPayload = view.getUint32(pos, true);
    pos += 4;
    const R = bytes[pos++]!;
    const L = view.getUint32(pos, true);
    pos += 4;
    const finalState = view.getUint32(pos, true);
    pos += 4;
    const symbolCount = view.getUint32(pos, true);
    pos += 4;

    const entryCount = view.getUint16(pos, true);
    pos += 2;

    if (pos + entryCount * 6 + 4 > bytes.byteLength) {
      throw new Error(`Invalid .tlac file: truncated ${name} frequency table`);
    }

    const entries: FrequencyTable["entries"] = new Array(entryCount);
    for (let i = 0; i < entryCount; i++) {
      const symbol = view.getUint16(pos, true);
      pos += 2;
      const frequency = view.getUint32(pos, true);
      pos += 4;
      entries[i] = { symbol, frequency };
    }

    const byteLength = view.getUint32(pos, true);
    pos += 4;

    if (pos + byteLength > bytes.byteLength) {
      throw new Error(`Invalid .tlac file: truncated ${name} stream bytes`);
    }

    const streamBytes = bytes.slice(pos, pos + byteLength);
    pos += byteLength;

    return {
      table: {
        totalPayload,
        R,
        L,
        entries,
      },
      encoded: {
        bytes: streamBytes,
        finalState,
        symbolCount,
      },
    };
  };

  const structure = readStream("structure");
  const colors = readStream("colors");
  const residuals = readStream("residuals");
  const deferredPixels = readStream("deferredPixels");

  const payload: EncodedPayload = {
    size,
    structure,
    colors,
    residuals,
    deferredPixels,
  };

  return {
    header: {
      magic: "TLAC",
      version: VERSION,
      size,
      k: Math.round(Math.log2(size)),
      stackCap,
      threshold,
      deferredPixelCount,
      finalAnsState,
      encodedBytes,
    },
    payload,
  };
}
