import { InputSymbol } from "../types/symbols";
import { splitQuadrants } from "./splitQuadrants";

export interface TraverseResult {
  structure: InputSymbol[];
  colors: Uint8Array;
  residuals: Int16Array;
  deferredPixels: Uint8Array;
}

export const traverse = (
  pixels: Uint8Array,
  params: {
    maxDepth: number;
    threshold: number;
  }
): TraverseResult => {
  const structure: InputSymbol[] = [];
  const colors: number[] = [];
  const residuals: number[] = [];
  const deferredPixels: number[] = [];

  const resolve = (vPixels: Uint8Array, depth: number) => {
    // e
    const uniquePixels = [...new Set(vPixels)];
    if (uniquePixels.length === 1) {
      structure.push(InputSymbol.EXACT);
      colors.push(uniquePixels[0]!);
      return;
    }

    // a
    let sum = 0;
    for (let i = 0; i < vPixels.length; i++) {
      sum += vPixels[i]!;
    }
    const mean = sum / vPixels.length;

    let sqDiffSum = 0;
    for (let i = 0; i < vPixels.length; i++) {
      const diff = vPixels[i]! - mean;
      sqDiffSum += diff * diff;
    }
    const stddev = Math.sqrt(sqDiffSum / vPixels.length);

    if (stddev <= params.threshold) {
      const approxPixel = Math.round(mean);
      structure.push(InputSymbol.APPROXIMATE);
      colors.push(approxPixel);
      for (let i = 0; i < vPixels.length; i++) {
        residuals.push(vPixels[i]! - approxPixel);
      }
      return;
    }

    // d
    if (depth >= params.maxDepth) {
      structure.push(InputSymbol.DEFERRED);
      for (let i = 0; i < vPixels.length; i++) {
        deferredPixels.push(vPixels[i]!);
      }
      return;
    }

    // D
    structure.push(InputSymbol.DESCEND);
    const children = splitQuadrants(vPixels);
    for (let i = 0; i < children.length; i++) {
      resolve(children[i]!, depth + 1);
    }
  };

  resolve(pixels, 0);

  return {
    structure,
    colors: Uint8Array.from(colors),
    residuals: Int16Array.from(residuals),
    deferredPixels: Uint8Array.from(deferredPixels),
  };
};
