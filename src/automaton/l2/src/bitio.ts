// bit writer + bit reader
// LSB first: the first bit written/read goes into bit 0 of the first byte.
// both classes must agree on this or round trips will fail

class BitWriter {
    private bytes: number[] = [];
    private bitPos = 0;

    write(value: number, nbBits: number): void {
        // nbBits = 0 writes nothing (this is the K = 1 case)
        for (let i = 0; i < nbBits; i++) {
            const bit = (value >> i) & 1;
            const byteIndex = this.bitPos >> 3;
            if (byteIndex >= this.bytes.length) {
                this.bytes.push(0);
            }
            this.bytes[byteIndex] = this.bytes[byteIndex]! | (bit << (this.bitPos & 7));
            this.bitPos++;
        }
    }

    toBytes(): Uint8Array {
        return Uint8Array.from(this.bytes);
    }
}

class BitReader {
    private bytes: Uint8Array;
    private bitPos = 0;

    constructor(bytes: Uint8Array) {
        this.bytes = bytes;
    }

    read(nbBits: number): number {
        // nbBits = 0 reads nothing and returns 0 (this is the K = 1 case)
        let value = 0;
        for (let i = 0; i < nbBits; i++) {
            const byteIndex = this.bitPos >> 3;
            if (byteIndex >= this.bytes.length) {
                throw new Error("BitReader ran past the end of the stream");
            }
            const bit = (this.bytes[byteIndex]! >> (this.bitPos & 7)) & 1;
            value |= bit << i;
            this.bitPos++;
        }
        return value;
    }
}

export { BitWriter, BitReader, runBitioTests };


// mock from here

function runBitioTests(): void {
  // [value, nbBits] chunks, including 0-bit chunks and ones that cross byte borders
  const chunks: Array<[number, number]> = [
    [5, 3], [0, 0], [1, 1], [255, 8], [0, 5], [1023, 10], [0, 0], [2, 2], [9, 4],
  ];

  const writer = new BitWriter();
  for (const [value, nbBits] of chunks) {
    writer.write(value, nbBits);
  }
  const bytes = writer.toBytes();

  const reader = new BitReader(bytes);
  for (const [value, nbBits] of chunks) {
    const got = reader.read(nbBits);
    if (got !== value) {
      throw new Error(`Bitio invariant violated: wrote ${value} (${nbBits} bits), read ${got}`);
    }
  }

  // reading past the end has to throw, not return garbage
  let threw = false;
  try {
    new BitReader(new Uint8Array(0)).read(1);
  } catch {
    threw = true;
  }
  if (!threw) {
    throw new Error("Bitio invariant violated: reading an empty stream did not throw");
  }

  console.log(`\nOK bitio | ${chunks.length} chunks -> ${bytes.length}B and back`);
}