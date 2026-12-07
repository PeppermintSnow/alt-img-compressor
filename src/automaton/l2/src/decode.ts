// decode table + decoder
// the decoder is a finite-state transducer (moore style, output depends on the state only)
//   states Q   : the slots 0..L-1
//   input tape : the bit stream, state q reads nbBits[q] bits
//   output     : one symbol per step, symbol[q]
//   transition : next = base[q] + bits
//   start state: finalState - L (x0 from the encoder, shifted down to 0..L-1)
// parts: DecodeTable (the machine), buildDecodeTable (builds it), decoderStep (one move), decode (runs it)

import { count, quantize, spread, mockCases, cloneTable, createMockUint8Array } from "./tables.js";
import { BitReader } from "./bitio.js";
import type { FrequencyTable, Spread } from "./tables.js";

// the machine's definition, indexed by state (slot)
interface DecodeTable {
    R: number;
    L: number;            // number of states
    symbol: Uint16Array;  // output of each state
    nbBits: Uint8Array;   // how many bits each state reads from the tape
    base: Uint16Array;    // transition: next state = base + bits read
}

// defines every state's output and transition, spread decides which state gets which symbol
function buildDecodeTable(tableDetails: FrequencyTable, spreadTable: Spread): DecodeTable {
    const {R, L, entries} = tableDetails;

    const symbol = new Uint16Array(L);
    const nbBits = new Uint8Array(L);
    const base = new Uint16Array(L);

    if (entries.length === 0) {
        return {R, L, symbol, nbBits, base}; // empty input, nothing to build
    }

    // next[s] starts at freq of s, every time we see s in the slots it goes up by one
    const next = new Map<number, number>();
    for (const entry of entries) {
        next.set(entry.symbol, entry.frequency);
    }

    for (let i = 0; i < L; i++) {
        const _symbol = spreadTable[i]!;
        const x = next.get(_symbol)!;
        next.set(_symbol, x + 1);

        // 31 - clz32(x) is floor(log2(x)) for integers
        const _nbBits = R - (31 - Math.clz32(x));

        symbol[i] = _symbol;
        nbBits[i] = _nbBits;
        base[i] = (x << _nbBits) - L;
    }

    return {R, L, symbol, nbBits, base};
}

// ONE transition of the decoder: from `state`, read bits off the tape, emit the symbol, move
function decoderStep(
    decodeTable: DecodeTable,
    state: number,
    reader: BitReader
): { output: number; nextState: number } {
    const {symbol, nbBits, base} = decodeTable;
    const output = symbol[state]!;
    const bits = reader.read(nbBits[state]!);
    return {output, nextState: base[state]! + bits};
}

// the runner: sets the start state and keeps taking transitions, the logic is all in decoderStep
// finalState is what the encoder ended on (x0), it is in [L, 2L)
function decode(
    bytes: Uint8Array,
    finalState: number,
    symbolCount: number,
    decodeTable: DecodeTable
): Uint8Array {
    const {L} = decodeTable;
    const out = new Uint8Array(symbolCount);

    if (symbolCount === 0) {
        return out;
    }

    if (finalState < L || finalState >= 2 * L) {
        throw new Error(`Decode: state ${finalState} is outside [${L}, ${2 * L})`);
    }

    const reader = new BitReader(bytes); // the input tape
    let state = finalState - L;          // start state, machine states are 0..L-1

    for (let i = 0; i < symbolCount; i++) {
        const step = decoderStep(decodeTable, state, reader);
        out[i] = step.output;
        state = step.nextState;
    }

    return out;
}

export { buildDecodeTable, decode, runDecodeTests };
export type { DecodeTable };

// mock from here

function displayDecodeTable(label: string, decodeTable: DecodeTable): void {
  console.log(`\n=== ${label} ===`);
  console.log(`R=${decodeTable.R} | L=${decodeTable.L}`);
  console.table(
    Array.from(decodeTable.symbol).map((s, i) => ({
      slot: i,
      symbol: s,
      nbBits: decodeTable.nbBits[i],
      base: decodeTable.base[i],
    }))
  );
}

function verifyDecodeTable(decodeTable: DecodeTable): void {
  // for each symbol, the ranges [base, base + 2^nbBits) of ITS slots should cover 0..L-1 exactly once
  const {L, symbol, nbBits, base} = decodeTable;
  const coveredBySymbol = new Map<number, Uint8Array>();

  for (let i = 0; i < L; i++) {
    const _symbol = symbol[i]!;
    if (!coveredBySymbol.has(_symbol)) {
      coveredBySymbol.set(_symbol, new Uint8Array(L));
    }
    const covered = coveredBySymbol.get(_symbol)!;

    const size = 1 << nbBits[i]!;
    if (base[i]! + size > L) {
      throw new Error(`Decode table invariant violated: slot ${i} range goes past L`);
    }
    for (let j = 0; j < size; j++) {
      covered[base[i]! + j]!++;
    }
  }

  for (const [_symbol, covered] of coveredBySymbol) {
    for (let state = 0; state < L; state++) {
      if (covered[state] !== 1) {
        throw new Error(
          `Decode table invariant violated: symbol ${_symbol} covers state ${state} ${covered[state]} times`
        );
      }
    }
  }
}

function runDecodeTests(): void {
  for (const testCase of mockCases) {
    const rawTable = count(testCase.data);
    if (rawTable.entries.length === 0) continue; // empty input has no symbols to decode

    const quantizedTable = quantize(cloneTable(rawTable));
    const spreadTable = spread(quantizedTable);
    const decodeTable = buildDecodeTable(quantizedTable, spreadTable);

    verifyDecodeTable(decodeTable);
    displayDecodeTable(`${testCase.name} — Decode Table`, decodeTable);
  }

  // K = 1: every nbBits should be 0, so decoding reads nothing from an empty stream
  const single = quantize(count(createMockUint8Array("single", 32, 1)));
  const singleDecode = buildDecodeTable(single, spread(single));
  const out = decode(new Uint8Array(0), single.L, 5, singleDecode);
  console.log(`\nK=1 decode: ${Array.from(out).join(" ")}`); // expect five 128s
}

// no runDecodeTests() call here, test/run.ts calls it.