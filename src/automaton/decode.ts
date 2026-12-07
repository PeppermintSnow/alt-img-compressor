import type { EncodedPayload, FseStream } from "./encode";
import { buildDecodeTable, decode as decodeFse } from "./l2/decode";
import { spread } from "./l2/tables";
import { uint8ToResiduals } from "./types/residuals";
import { InputSymbol, structureFromUint8 } from "./types/symbols";

const decodeStream = (stream: FseStream): Uint8Array => {
  const decodeTable = buildDecodeTable(stream.table, spread(stream.table));
  return decodeFse(
    stream.encoded.bytes,
    stream.encoded.finalState,
    stream.encoded.symbolCount,
    decodeTable
  );
};

export const decode = (payload: EncodedPayload): Uint8Array => {
  const size = payload.size;
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error(`Invalid payload size: ${size}`);
  }

  const structure = structureFromUint8(decodeStream(payload.structure));
  const colors = decodeStream(payload.colors);
  const residuals = uint8ToResiduals(decodeStream(payload.residuals));
  const deferredPixels = decodeStream(payload.deferredPixels);

  let symIdx = 0;
  let colorIdx = 0;
  let resIdx = 0;
  let defIdx = 0;

  const out = new Uint8Array(size * size);

  const writeBlock = (
    rowStart: number,
    colStart: number,
    blockSize: number,
    fillFn: (rOffset: number, cOffset: number) => number
  ) => {
    for (let r = 0; r < blockSize; r++) {
      const rowBase = (rowStart + r) * size;
      for (let c = 0; c < blockSize; c++) {
        out[rowBase + colStart + c] = fillFn(r, c);
      }
    }
  };

  const readNode = (rowStart: number, colStart: number, blockSize: number): void => {
    if (symIdx >= structure.length) {
      throw new Error("Unexpected end of structure stream during decode");
    }

    const sym = structure[symIdx++]!;
    const area = blockSize * blockSize;

    switch (sym) {
      case InputSymbol.EXACT: {
        if (colorIdx >= colors.length) {
          throw new Error("Colors stream exhausted on EXACT leaf");
        }
        const value = colors[colorIdx++]!;
        writeBlock(rowStart, colStart, blockSize, () => value);
        return;
      }

      case InputSymbol.APPROXIMATE: {
        if (colorIdx >= colors.length) {
          throw new Error("Colors stream exhausted on APPROXIMATE leaf");
        }
        if (resIdx + area > residuals.length) {
          throw new Error("Residuals stream exhausted on APPROXIMATE leaf");
        }
        const baseColor = colors[colorIdx++]!;
        const blockResiduals = new Int16Array(area);
        for (let i = 0; i < area; i++) {
          blockResiduals[i] = residuals[resIdx++]!;
        }
        writeBlock(rowStart, colStart, blockSize, (r, c) => {
          const val = baseColor + blockResiduals[r * blockSize + c]!;
          return Math.max(0, Math.min(255, val));
        });
        return;
      }

      case InputSymbol.DEFERRED: {
        if (defIdx + area > deferredPixels.length) {
          throw new Error("Deferred pixels stream exhausted on DEFERRED leaf");
        }
        const start = defIdx;
        defIdx += area;
        writeBlock(rowStart, colStart, blockSize, (r, c) => {
          return deferredPixels[start + r * blockSize + c]!;
        });
        return;
      }

      case InputSymbol.DESCEND: {
        if (blockSize < 2 || blockSize % 2 !== 0) {
          throw new Error(`Cannot descend from block size ${blockSize}`);
        }
        const half = blockSize / 2;
        // Matches splitQuadrants order: TR, TL, BL, BR
        readNode(rowStart, colStart + half, half); // TR
        readNode(rowStart, colStart, half);         // TL
        readNode(rowStart + half, colStart, half); // BL
        readNode(rowStart + half, colStart + half, half); // BR
        return;
      }

      default: {
        const _exhaustive: never = sym;
        throw new Error(`Unhandled structure symbol: ${_exhaustive}`);
      }
    }
  };

  readNode(0, 0, size);

  if (symIdx !== structure.length) {
    throw new Error(
      `Trailing structure symbols: consumed ${symIdx} of ${structure.length}`
    );
  }

  return out;
};
