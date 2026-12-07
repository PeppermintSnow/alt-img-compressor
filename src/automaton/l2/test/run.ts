// the only place that triggers the mocks, one run shows every stage in order
import { runTests } from "../src/tables.js";
import { runBitioTests } from "../src/bitio.js";
import { runDecodeTests } from "../src/decode.js";
import { runEncodeTests } from "../src/encode.js";

runTests();         // count -> quantize -> spread
runBitioTests();    // bit writer/reader agree
runDecodeTests();   // decode table checks
runEncodeTests();   // round trips

console.log("\nALL MOCK TESTS PASSED");