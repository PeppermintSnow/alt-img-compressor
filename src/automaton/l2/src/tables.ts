// count, quantize, spread 
// Uint8Array since we use 1 byte to represent a pixel intensity/value
// Backlogs:
// optimize spread (by dudas implementation)

//type Params = { R: number;  // probability precision 2^(R) 
//                L: number}  // L = 1 << R 

export type Spread = Uint16Array   // OF LENGTH L, a symbol own a set amount of slots (not necessarily contiguous)

interface SymbolEntry {
    symbol: number;
    frequency: number;
}

export interface FrequencyTable {
    totalPayload: number;
    R: number; // bit specificationisms
    L: number;  // table size
    entries: SymbolEntry[];
}

export function count(data: Uint8Array): FrequencyTable {
    // lets do key-value map to record
    const totalPayload = data.length
    const rawCounts = new Map<number, number>();

    for (let i = 0; i < data.length; i++) {
        const _symbol: number = data[i];
        if (_symbol === undefined) continue;
        rawCounts.set(_symbol, (rawCounts.get(_symbol) ?? 0) + 1); 
    }

    const symbolEntries: SymbolEntry[] = Array.from(rawCounts.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([symbol, frequency]) => ({symbol, frequency}));

    const K = symbolEntries.length;
    let L = 1;
    let R = 0;

    while(L < K) { // L: Table size, K: Total number of symbols
        L = L << 1;
        R++;
    }

    if (K > 0){// move up one to get better probabilities
        L = L << 1;
        R++;
    }
    
    return {
        totalPayload,
        R,
        L,
        entries: symbolEntries
    };
}

// structure of counts: [total pixels raw, total unique symbol count, symbol 1, freq of symbol 1, ... , symbol n, freq of symbol n]
// first symbol at index 2, first frequency at index 3

export function quantize(tableDetails: FrequencyTable): FrequencyTable {
    // compute empirical probabilitieshayna and then quantize natin kanya kanya nato  
    // get offset because of normalization
    // if negative difference then reduce largest frequencies
    // else since positive difference, add to the lowest frequencies
    const {totalPayload, L, entries} = tableDetails;

    if (totalPayload === 0 || entries.length === 0) {
        return tableDetails;
    }

    let offset = L;

    for (const entry of entries) {
        const quantized = Math.max(1, Math.round((entry.frequency/totalPayload)*L));
        entry.frequency = quantized;
        offset -= quantized;
    }

    //balance offsets
    while (offset < 0) {
        const byLargest = [...entries].sort(
            (a, b) => b.frequency - a.frequency || b.symbol - a.symbol
        ); // js makesure its sorted af
        let adjusted = false; // prevent slipping into infinite loop becoz no entry can be legally changed
        for (const entry of byLargest) {
            if (entry.frequency > 1) {
                entry.frequency -= 1;
                offset++;
                adjusted = true;
                if (offset === 0) break;
            }
        }
        if (!adjusted) break;
    }

    while (offset > 0) {
        const byLowest = [...entries].sort(
            (a, b) => a.frequency - b.frequency || a.symbol - b.symbol
        ); // allocate more to the low freqs
        for (const entry of byLowest) {
            entry.frequency += 1;
            offset--;
            if (offset === 0) break;
        }
    }

    entries.sort((a, b) => b.symbol - a.symbol);

    const actualSum = entries.reduce((acc, entry) => acc + entry.frequency, 0);

    if (actualSum !== L) {
      throw new Error(
        `Quantization invariant violated: expected sum ${L}, got ${actualSum}`
      );
    }

    return tableDetails;

}

export function spread(tableDetails: FrequencyTable): Spread {
    // slot -> symbol, length L. a symbol owns `frequency` slots, scattered around
    const {L, entries} = tableDetails;
    const table: Spread = new Uint16Array(L);

    if (entries.length === 0) {
        return table;
    }

    const mask = L - 1; // L is a power of 2 so & mask is the same as % L
    // FSE style step. | 1 forces it odd, because an even step on small tables
    // (L = 2 or 8) would never visit every slot
    const step = ((L >> 1) + (L >> 3) + 3) | 1;
    let pos = 0;

    for (const entry of entries) {
        for (let i = 0; i < entry.frequency; i++) {
            table[pos] = entry.symbol;
            pos = (pos + step) & mask;
        }
    }

    return table;
}


// mock from here

// --- Display & Mock Utilities ---

export function cloneTable(table: FrequencyTable): FrequencyTable {
  return {
    totalPayload: table.totalPayload,
    R: table.R,
    L: table.L,
    entries: table.entries.map((e) => ({ ...e })),
  };
}

export function displayTable(label: string, table: FrequencyTable): void {
  const sum = table.entries.reduce((acc, e) => acc + e.frequency, 0);
  console.log(`\n=== ${label} ===`);
  console.log(
    `totalPayload=${table.totalPayload} | K=${table.entries.length} | R=${table.R} | L=${table.L} | freqSum=${sum}`
  );
  console.table(
    table.entries.map((e) => ({
      symbol: e.symbol,
      frequency: e.frequency,
      prob: sum > 0 ? (e.frequency / sum).toFixed(4) : "0.0000",
    }))
  );
}

export function createMockUint8Array(
  pattern: "skewed" | "uniform" | "single" | "empty",
  length = 256,
  uniqueSymbols = 6
): Uint8Array {
  if (pattern === "empty" || length === 0) {
    return new Uint8Array(0);
  }

  if (pattern === "single") {
    return new Uint8Array(length).fill(128);
  }

  const out = new Uint8Array(length);
  const k = Math.max(1, Math.min(uniqueSymbols, 256));

  if (pattern === "uniform") {
    for (let i = 0; i < length; i++) {
      out[i] = (i % k) * 20 + 10;
    }
    return out;
  }

  let seed = 4219;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  const symbols = Array.from({ length: k }, (_, idx) => 240 - idx * 25);
  for (let i = 0; i < length; i++) {
    const r = nextRand();
    const bucket = Math.min(k - 1, Math.floor(Math.pow(r, 2.2) * k));
    out[i] = symbols[bucket]!;
  }

  return out;
}

export function displaySpread(label: string, table: FrequencyTable, spreadTable: Spread): void {
  console.log(`\n=== ${label} ===`);
  console.log(`L=${table.L} | slots: ${Array.from(spreadTable).join(" ")}`);
}

export function verifySpread(table: FrequencyTable, spreadTable: Spread): void {
  // every symbol should show up exactly `frequency` times and the slots should add up to L
  if (spreadTable.length !== table.L) {
    throw new Error(`Spread invariant violated: expected length ${table.L}, got ${spreadTable.length}`);
  }

  if (table.entries.length === 0) return; // nothing to check on empty input

  const seen = new Map<number, number>();
  for (let i = 0; i < spreadTable.length; i++) {
    const _symbol = spreadTable[i]!;
    seen.set(_symbol, (seen.get(_symbol) ?? 0) + 1);
  }

  for (const entry of table.entries) {
    const got = seen.get(entry.symbol) ?? 0;
    if (got !== entry.frequency) {
      throw new Error(
        `Spread invariant violated: symbol ${entry.symbol} expected ${entry.frequency} slots, got ${got}`
      );
    }
  }

  if (seen.size !== table.entries.length) {
    throw new Error(`Spread invariant violated: found symbols that are not in the table`);
  }
}

// shared by tables.ts, decode.ts and encode.ts so every stage tests the same inputs
export const mockCases: Array<{ name: string; data: Uint8Array }> = [
  { name: "Skewed 64 bytes (5 symbols)", data: createMockUint8Array("skewed", 64, 5) },
  { name: "Uniform 60 bytes (6 symbols)", data: createMockUint8Array("uniform", 60, 6) },
  { name: "Single symbol 32 bytes", data: createMockUint8Array("single", 32, 1) },
  { name: "Empty 0 bytes", data: createMockUint8Array("empty", 0, 0) },
  { name: "Uniform 24 bytes (3 symbols, L=8)", data: createMockUint8Array("uniform", 24, 3) },
];

export function runTests(): void {
  for (const testCase of mockCases) {
    const rawTable = count(testCase.data);
    displayTable(`${testCase.name} — Raw Counts`, rawTable);

    const quantizedTable = quantize(cloneTable(rawTable));
    displayTable(`${testCase.name} — Quantized (L=${quantizedTable.L})`, quantizedTable);

    const spreadTable = spread(quantizedTable);
    verifySpread(quantizedTable, spreadTable);
    displaySpread(`${testCase.name} — Spread`, quantizedTable, spreadTable);
  }
}

// no runTests() call here, it gets called through encode.ts
