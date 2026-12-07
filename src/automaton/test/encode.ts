import { encode } from "../encode";

const square8x8 = new Uint8Array([
  220, 220, 220, 220, 145,  90, 100, 100,
  220, 200, 220, 195, 180,  90, 100, 100,
  220, 220, 195, 190,  90,  90,  60, 170,
  220, 220, 190,  90,  90, 130, 150,  90,
   30,  30,  95,  80, 165, 135, 140, 140,
   30,  30,  45,  45,  55,  89, 100,  95,
   30,  30,  30,  30,  43,  80,  95,  97,
   30,  30,  32,  42,  50,  60,  63,  63,
]);

const run = (label: string, params: { maxDepth: number; threshold: number }) => {
  try {
    const out = encode(square8x8, params);
    console.log(`\n=== ${label} (maxDepth=${params.maxDepth}, threshold=${params.threshold}) ===`);
    for (const [name, stream] of [
      ["structure", out.structure],
      ["colors", out.colors],
      ["residuals", out.residuals],
      ["deferredPixels", out.deferredPixels],
    ] as const) {
      console.log(
        `  ${name.padEnd(15)} symbols=${String(stream.encoded.symbolCount).padStart(3)} | ` +
        `bytes=${String(stream.encoded.bytes.length).padStart(3)} | ` +
        `L=${String(stream.table.L).padStart(3)} | ` +
        `finalState=${stream.encoded.finalState}`
      );
    }
  } catch (err) {
    console.error(`\n[${label}] failed:`, (err as Error).message);
  }
};

run("Shallow + tight threshold", { maxDepth: 1, threshold: 15 });
run("Medium depth + moderate threshold", { maxDepth: 2, threshold: 25 });
run("Deep + loose threshold", { maxDepth: 3, threshold: 40 });
