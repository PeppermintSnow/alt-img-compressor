// the only place that triggers the mocks, one run shows every stage in order
import { runTests } from "../tables";
import { runBitioTests } from "../bitio";
import { runDecodeTests } from "../decode";
import { runEncodeTests } from "../encode";

runTests();         // count -> quantize -> spread
runBitioTests();    // bit writer/reader agree
runDecodeTests();   // decode table checks
runEncodeTests();   // round trips

console.log("\nALL MOCK TESTS PASSED");
