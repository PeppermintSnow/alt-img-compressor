// encoder (reverse pass) + round trip tests
// the encoder is the decoder's transducer run backwards, same states, same table
//   states Q   : the slots 0..L-1 (same as the decoder)
//   input tape : the symbols, taken last -> first
//   output     : a chunk (value, nbBits) per step
//   transition : (state, symbol) -> the slot of that symbol whose range [base, base + 2^nbBits) holds the state
//                the chunk is state - base[slot], the slot is the next state
//   start state: 0 (anything in 0..L-1 works)
//   end state  : final state + L = x0, the decoder starts there
// NOT part of the fsm: reading the input backwards and writing the chunks in reverse (a wrapper around it)
// parts: buildSlotsBySymbol (lookup), encoderStep (one move), encode (runs it + the wrapper)
// Backlogs:
// replace the linear slot scan with a real encode table
// header (finalState + symbolCount) is not packed into bytes yet

import { count, quantize, spread, mockCases, createMockUint8Array } from "./tables.js";
import { BitWriter } from "./bitio.js";
import { buildDecodeTable, decode } from "./decode.js";
import type { DecodeTable } from "./decode.js";

interface EncodedData {
    bytes: Uint8Array;
    finalState: number;   // x0, in [L, 2L), the decoder starts here
    symbolCount: number;  // the decoder needs this to know when to stop
}

interface Chunk {
    value: number;
    nbBits: number;
}

// the encoder's lookup: which states (slots) emit each symbol, the decoder table read backwards
function buildSlotsBySymbol(decodeTable: DecodeTable): Map<number, number[]> {
    const {L, symbol} = decodeTable;
    const slotsBySymbol = new Map<number, number[]>();
    for (let i = 0; i < L; i++) {
        const _symbol = symbol[i]!;
        if (!slotsBySymbol.has(_symbol)) {
            slotsBySymbol.set(_symbol, []);
        }
        slotsBySymbol.get(_symbol)!.push(i);
    }
    return slotsBySymbol;
}

// ONE transition of the encoder: `state` is where the decoder will be AFTER reading this symbol's bits.
// find the state (slot) the decoder would have been in BEFORE, it emits the symbol and its range holds `state`
function encoderStep(
    decodeTable: DecodeTable,
    slotsBySymbol: Map<number, number[]>,
    state: number,
    _symbol: number
): { chunk: Chunk; nextState: number } {
    const {nbBits, base} = decodeTable;
    const slots = slotsBySymbol.get(_symbol);
    if (slots === undefined) {
        throw new Error(`Encode: symbol ${_symbol} is not in the table`);
    }

    for (const slot of slots) {
        const size = 1 << nbBits[slot]!;
        if (state >= base[slot]! && state < base[slot]! + size) {
            return {
                chunk: {value: state - base[slot]!, nbBits: nbBits[slot]!},
                nextState: slot,
            };
        }
    }

    throw new Error(`Encode: no slot of symbol ${_symbol} covers state ${state}`);
}

// the runner: takes transitions over the input from the back, the logic is all in encoderStep
function encode(data: Uint8Array, decodeTable: DecodeTable): EncodedData {
    const {L} = decodeTable;

    if (data.length === 0) {
        return {bytes: new Uint8Array(0), finalState: L, symbolCount: 0};
    }

    const slotsBySymbol = buildSlotsBySymbol(decodeTable);
    const chunks: Chunk[] = [];
    let state = 0; // start state, the last symbol's bits are ignored by the decoder anyway

    // wrapper part 1: input is read backwards
    for (let i = data.length - 1; i >= 0; i--) {
        const step = encoderStep(decodeTable, slotsBySymbol, state, data[i]!);
        chunks.push(step.chunk);
        state = step.nextState;
    }

    // wrapper part 2: chunks were made last -> first, the decoder reads first -> last, so write them reversed
    const writer = new BitWriter(); // the output tape
    for (let i = chunks.length - 1; i >= 0; i--) {
        writer.write(chunks[i]!.value, chunks[i]!.nbBits);
    }

    return {bytes: writer.toBytes(), finalState: state + L, symbolCount: data.length};
}

export { encode, runEncodeTests };
export type { EncodedData };


// mock from here

function roundTrip(name: string, data: Uint8Array): void {
  const quantizedTable = quantize(count(data));
  const decodeTable = buildDecodeTable(quantizedTable, spread(quantizedTable));

  const encoded = encode(data, decodeTable);
  const decoded = decode(encoded.bytes, encoded.finalState, encoded.symbolCount, decodeTable);

  if (decoded.length !== data.length) {
    throw new Error(`Round trip failed (${name}): length ${data.length} became ${decoded.length}`);
  }
  for (let i = 0; i < data.length; i++) {
    if (decoded[i] !== data[i]) {
      throw new Error(`Round trip failed (${name}): index ${i} expected ${data[i]}, got ${decoded[i]}`);
    }
  }

  console.log(
    `OK ${name} | in=${data.length}B -> out=${encoded.bytes.length}B | finalState=${encoded.finalState} | L=${quantizedTable.L}`
  );
}

function runEncodeTests(): void {
  console.log("\n=== Round trips (mockCases) ===");
  for (const testCase of mockCases) {
    roundTrip(testCase.name, testCase.data);
  }

  // edge cases and a sweep over lengths and alphabet sizes
  console.log("\n=== Round trips (sweep) ===");
  roundTrip("Length 1", new Uint8Array([42]));
  roundTrip("Length 2 same", new Uint8Array([7, 7]));
  roundTrip("Length 2 different", new Uint8Array([7, 9]));
  roundTrip("All 256 symbols", Uint8Array.from({ length: 256 }, (_, i) => i));

  const lengths = [1, 2, 7, 100, 500];
  const alphabetSizes = [1, 2, 3, 5, 9];
  for (const length of lengths) {
    for (const k of alphabetSizes) {
      roundTrip(`skewed len=${length} k=${k}`, createMockUint8Array("skewed", length, k));
      roundTrip(`uniform len=${length} k=${k}`, createMockUint8Array("uniform", length, k));
    }
  }
}

// no runEncodeTests() call here, test/run.ts calls it