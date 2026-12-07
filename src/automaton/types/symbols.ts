export enum InputSymbol {
  DESCEND = 'D',
  EXACT = 'e',
  APPROXIMATE = 'a',
  DEFERRED = 'd',
}

export const symbolToCode = (sym: InputSymbol): number => {
  switch (sym) {
    case InputSymbol.DESCEND:
      return 0;
    case InputSymbol.EXACT:
      return 1;
    case InputSymbol.APPROXIMATE:
      return 2;
    case InputSymbol.DEFERRED:
      return 3;
  }
};

export const codeToSymbol = (code: number): InputSymbol => {
  switch (code) {
    case 0:
      return InputSymbol.DESCEND;
    case 1:
      return InputSymbol.EXACT;
    case 2:
      return InputSymbol.APPROXIMATE;
    case 3:
      return InputSymbol.DEFERRED;
    default:
      throw new Error(`Unknown structure code: ${code}`);
  }
};

export const structureToUint8 = (structure: InputSymbol[]): Uint8Array => {
  const out = new Uint8Array(structure.length);
  for (let i = 0; i < structure.length; i++) {
    out[i] = symbolToCode(structure[i]!);
  }
  return out;
};

export const structureFromUint8 = (bytes: Uint8Array): InputSymbol[] => {
  const out: InputSymbol[] = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = codeToSymbol(bytes[i]!);
  }
  return out;
};
