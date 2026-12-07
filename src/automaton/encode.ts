import { traverse } from "./l1/traverse";
import { structureToUint8 } from "./types/symbols";
import { residualsToUint8 } from "./types/residuals";
import { count, quantize, spread, type FrequencyTable } from "./l2/tables";
import { buildDecodeTable } from "./l2/decode";
import { encode as encodeFse, type EncodedData } from "./l2/encode";

export interface FseStream {
  encoded: EncodedData;
  table: FrequencyTable;
}

export interface EncodedPayload {
  size: number; // side length N for an N x N input
  structure: FseStream;
  colors: FseStream;
  residuals: FseStream;
  deferredPixels: FseStream;
}

const encodeStream = (raw: Uint8Array): FseStream => {
  const rawTable = count(raw);
  const quantizedTable = quantize({
    totalPayload: rawTable.totalPayload,
    R: rawTable.R,
    L: rawTable.L,
    entries: rawTable.entries.map((e) => ({ ...e })),
  });
  const decodeTable = buildDecodeTable(quantizedTable, spread(quantizedTable));
  const encoded = encodeFse(raw, decodeTable);

  return {
    encoded,
    table: quantizedTable,
  };
};

export const encode = (
  pixels: Uint8Array,
  params: {
    maxDepth: number;
    threshold: number;
  }
): EncodedPayload => {
  const size = Math.sqrt(pixels.length);
  if (!Number.isInteger(size)) {
    throw new Error(`Expected square pixel buffer, got length ${pixels.length}`);
  }

  // 1. L1 quadtree traversal
  const { structure, colors, residuals, deferredPixels } = traverse(pixels, params);

  // 2. Convert streams to Uint8Array and run L2 forward encoding
  return {
    size,
    structure: encodeStream(structureToUint8(structure)),
    colors: encodeStream(colors),
    residuals: encodeStream(residualsToUint8(residuals)),
    deferredPixels: encodeStream(deferredPixels),
  };
};
