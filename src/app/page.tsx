"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { encode, type EncodedPayload } from "@/automaton/encode";
import { decode } from "@/automaton/decode";
import {
  fileToAutoSquareGrayscale,
  grayscaleToImageData,
  isPowerOfTwo,
} from "@/utils/imageToGrayscale";
import { summarizePayload } from "@/utils/payloadMetrics";
import {
  buildTlacFile,
  parseTlac,
  serializeTlac,
  type TlacHeader,
} from "@/utils/tlacFormat";

const SIZES = [64, 128, 256, 512] as const;
const MAX_TRACE_SIZE = 256;

interface BlockItem {
  size: number;
  x: number;
  y: number;
}

interface TraceStep {
  step: number;
  symbol: "D" | "e" | "a" | "d";
  action: string;
  block: BlockItem;
  stackTop: BlockItem[];
  stackExtra: number;
  pixelsSnapshot: Uint8Array;
  tracedMask: Uint8Array;
}

function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      setTimeout(resolve, 0);
    });
  });
}

function formatBytes(bytes: number, signed = false): string {
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? "-" : signed && bytes > 0 ? "+" : "";

  if (abs >= 1024 * 1024) {
    return `${sign}${(abs / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (abs >= 1024) {
    return `${sign}${(abs / 1024).toFixed(2)} KB`;
  }
  return `${sign}${abs} B`;
}

function makeSample(kind: "flat" | "gradient" | "shapes" | "noise", size: number): Uint8Array {
  const out = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      if (kind === "flat") {
        out[idx] = 160;
      } else if (kind === "gradient") {
        out[idx] = Math.round(((x + y) / (2 * (size - 1))) * 255);
      } else if (kind === "shapes") {
        const cx = size * 0.5;
        const cy = size * 0.5;
        const r = size * 0.28;
        const inCircle = (x - cx) ** 2 + (y - cy) ** 2 <= r ** 2;
        const inBox =
          x > size * 0.15 && x < size * 0.42 && y > size * 0.55 && y < size * 0.85;
        out[idx] = inCircle ? 230 : inBox ? 90 : 35;
      } else {
        out[idx] = (Math.imul(idx + 1, 2654435761) >>> 24) & 0xff;
      }
    }
  }
  return out;
}

function fillRect(
  buf: Uint8Array,
  mask: Uint8Array,
  gridSize: number,
  x0: number,
  y0: number,
  w: number,
  val: number
) {
  const maxX = Math.min(gridSize, x0 + w);
  const maxY = Math.min(gridSize, y0 + w);
  for (let y = y0; y < maxY; y++) {
    const row = y * gridSize;
    for (let x = x0; x < maxX; x++) {
      const idx = row + x;
      buf[idx] = val & 0xff;
      mask[idx] = 1;
    }
  }
}

function blockRange(
  buf: Uint8Array,
  gridSize: number,
  x0: number,
  y0: number,
  w: number
): {
  min: number;
  max: number;
  mean: number;
} {
  let min = 255;
  let max = 0;
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y0 + w; y++) {
    const row = y * gridSize;
    for (let x = x0; x < x0 + w; x++) {
      const v = buf[row + x]!;
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      count++;
    }
  }
  return { min, max, mean: count > 0 ? Math.round(sum / count) : 0 };
}

function buildTraceSteps(
  pixels: Uint8Array,
  gridSize: number,
  maxDepth: number,
  threshold: number,
  maxSteps = 4000
): TraceStep[] {
  const steps: TraceStep[] = [];
  const canvas = new Uint8Array(gridSize * gridSize);
  const tracedMask = new Uint8Array(gridSize * gridSize);
  const stack: BlockItem[] = [{ size: gridSize, x: 0, y: 0 }];
  const maxGridDepth = Math.round(Math.log2(gridSize));

  while (stack.length > 0 && steps.length < maxSteps) {
    const current = stack.pop()!;
    const depth = Math.round(Math.log2(gridSize / current.size));
    const { min, max, mean } = blockRange(pixels, gridSize, current.x, current.y, current.size);
    const spread = max - min;

    let symbol: "D" | "e" | "a" | "d";
    let action: string;

    if (current.size > 1 && spread > threshold && depth < maxDepth && depth < maxGridDepth) {
      symbol = "D";
      action = "Divide: pop the block, push its 4 quadrants";
      const half = current.size >> 1;
      stack.push({ size: half, x: current.x + half, y: current.y + half });
      stack.push({ size: half, x: current.x, y: current.y + half });
      stack.push({ size: half, x: current.x + half, y: current.y });
      stack.push({ size: half, x: current.x, y: current.y });
    } else if (spread === 0) {
      symbol = "e";
      action = "Exact leaf: pop the block, emit 1 color";
      fillRect(canvas, tracedMask, gridSize, current.x, current.y, current.size, min);
    } else if (depth < maxDepth) {
      symbol = "a";
      action = "Approx leaf: pop the block, emit mean + residuals";
      fillRect(canvas, tracedMask, gridSize, current.x, current.y, current.size, mean);
    } else {
      symbol = "d";
      action = "Deferred block: pop the block, take pixels from tANS";
      for (let y = current.y; y < current.y + current.size; y++) {
        for (let x = current.x; x < current.x + current.size; x++) {
          const idx = y * gridSize + x;
          canvas[idx] = pixels[idx]!;
          tracedMask[idx] = 1;
        }
      }
    }

    const topFirst = [...stack].reverse();
    steps.push({
      step: steps.length + 1,
      symbol,
      action,
      block: current,
      stackTop: topFirst.slice(0, 5),
      stackExtra: Math.max(0, topFirst.length - 5),
      pixelsSnapshot: new Uint8Array(canvas),
      tracedMask: new Uint8Array(tracedMask),
    });
  }

  return steps;
}

function buildTracedImageData(step: TraceStep, gridSize: number): ImageData {
  const img = new ImageData(gridSize, gridSize);
  for (let i = 0, p = 0; i < step.pixelsSnapshot.length; i++, p += 4) {
    const v = step.pixelsSnapshot[i]!;
    img.data[p] = v;
    img.data[p + 1] = v;
    img.data[p + 2] = v;
    img.data[p + 3] = step.tracedMask[i] ? 255 : 0;
  }
  return img;
}

function symbolBadgeClass(sym: "D" | "e" | "a" | "d"): string {
  switch (sym) {
    case "D":
      return "bg-slate-700 text-slate-100 border-slate-500";
    case "e":
      return "bg-emerald-900/80 text-emerald-200 border-emerald-500/40";
    case "a":
      return "bg-sky-900/80 text-sky-200 border-sky-500/40";
    case "d":
      return "bg-amber-900/80 text-amber-200 border-amber-500/40";
  }
}

function symbolStrokeStyle(sym: "D" | "e" | "a" | "d"): string {
  switch (sym) {
    case "D":
      return "#cbd5e1";
    case "e":
      return "#34d399";
    case "a":
      return "#38bdf8";
    case "d":
      return "#fbbf24";
  }
}

export default function HomePage() {
  const [size, setSize] = useState<number>(128);
  const [maxDepth, setMaxDepth] = useState<number>(6);
  const [threshold, setThreshold] = useState<number>(10);
  const [autoCompress, setAutoCompress] = useState<boolean>(true);
  const [tlacOnlyMode, setTlacOnlyMode] = useState<boolean>(false);
  const [traceMode, setTraceMode] = useState<boolean>(false);

  const [pixels, setPixels] = useState<Uint8Array>(() => makeSample("shapes", 128));
  const [decodedPixels, setDecodedPixels] = useState<Uint8Array | null>(null);
  const [payload, setPayload] = useState<EncodedPayload | null>(null);
  const [tlacHeader, setTlacHeader] = useState<TlacHeader | null>(null);
  const [tlacFileInfo, setTlacFileInfo] = useState<{
    name: string;
    fileBytes: number;
    source: "encoded" | "imported";
  } | null>(null);
  const [encodeMs, setEncodeMs] = useState<number | null>(null);
  const [decodeMs, setDecodeMs] = useState<number | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [loadingLabel, setLoadingLabel] = useState<string>("Processing...");
  const [error, setError] = useState<string | null>(null);

  // Trace scrubber state
  const [traceIndex, setTraceIndex] = useState<number>(0);
  const [isPlayingTrace, setIsPlayingTrace] = useState<boolean>(false);
  const [traceFps, setTraceFps] = useState<number>(8);
  const [highlightBlock, setHighlightBlock] = useState<boolean>(true);

  const inputCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const decodedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const traceOriginalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const traceCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const canTrace = size <= MAX_TRACE_SIZE && pixels.length === size * size;

  const traceSteps = useMemo(() => {
    if (!traceMode || !canTrace) return [];
    return buildTraceSteps(pixels, size, maxDepth, threshold);
  }, [traceMode, canTrace, pixels, size, maxDepth, threshold]);

  useEffect(() => {
    if (!canTrace && traceMode) {
      setTraceMode(false);
      setIsPlayingTrace(false);
    }
  }, [canTrace, traceMode]);

  useEffect(() => {
    setTraceIndex(0);
    setIsPlayingTrace(false);
  }, [traceSteps.length]);

  useEffect(() => {
    if (!traceMode || !isPlayingTrace || traceSteps.length === 0) return;
    const intervalMs = Math.max(40, Math.round(1000 / traceFps));
    const timer = window.setInterval(() => {
      setTraceIndex((prev) => {
        if (prev + 1 >= traceSteps.length) {
          setIsPlayingTrace(false);
          return prev;
        }
        return prev + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [traceMode, isPlayingTrace, traceFps, traceSteps.length]);

  const activeTraceStep = traceSteps[traceIndex] ?? null;

  useEffect(() => {
    if (!traceMode || !canTrace) return;
    const canvas = traceOriginalCanvasRef.current;
    if (!canvas) return;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.putImageData(grayscaleToImageData(pixels, size), 0, 0);
  }, [traceMode, canTrace, pixels, size]);

  useEffect(() => {
    if (!traceMode) return;
    const canvas = traceCanvasRef.current;
    if (!canvas || !activeTraceStep) return;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, size, size);
    ctx.putImageData(buildTracedImageData(activeTraceStep, size), 0, 0);

    if (highlightBlock) {
      const { x, y, size: blockSize } = activeTraceStep.block;
      ctx.save();
      ctx.strokeStyle = symbolStrokeStyle(activeTraceStep.symbol);
      ctx.lineWidth = Math.max(0.5, size / 128);
      ctx.strokeRect(
        x + 0.5,
        y + 0.5,
        Math.max(1, blockSize - 1),
        Math.max(1, blockSize - 1)
      );
      ctx.restore();
    }
  }, [traceMode, activeTraceStep, size, highlightBlock]);

  const runEncodeAndDecode = async (buf: Uint8Array, depth: number, thresh: number) => {
    try {
      setError(null);
      setTlacOnlyMode(false);
      setLoadingLabel(`Encoding & decoding ${buf.length.toLocaleString()} pixels...`);
      setIsProcessing(true);
      await yieldToPaint();

      const t0 = performance.now();
      const res = encode(buf, { maxDepth: depth, threshold: thresh });
      const t1 = performance.now();
      setPayload(res);
      setEncodeMs(t1 - t0);

      const built = buildTlacFile(res, { maxDepth: depth, threshold: thresh });
      const binary = serializeTlac(res, { maxDepth: depth, threshold: thresh });
      setTlacHeader(built.header);
      setTlacFileInfo({
        name: `automaton-${res.size}x${res.size}-B${depth}-eps${thresh}.tlac`,
        fileBytes: binary.byteLength,
        source: "encoded",
      });

      const d0 = performance.now();
      const restored = decode(res);
      const d1 = performance.now();
      setDecodedPixels(restored);
      setDecodeMs(d1 - d0);
    } catch (err) {
      setDecodedPixels(null);
      setDecodeMs(null);
      setError(err instanceof Error ? err.message : "Encode/decode failed");
    } finally {
      setIsProcessing(false);
    }
  };

  useEffect(() => {
    if (autoCompress && !tlacOnlyMode && !traceMode) {
      void runEncodeAndDecode(pixels, maxDepth, threshold);
    }
  }, [pixels, maxDepth, threshold, autoCompress, tlacOnlyMode, traceMode]);

  useEffect(() => {
    if (tlacOnlyMode || traceMode) return;
    const canvas = inputCanvasRef.current;
    if (!canvas) return;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.putImageData(grayscaleToImageData(pixels, size), 0, 0);
  }, [pixels, size, tlacOnlyMode, traceMode]);

  useEffect(() => {
    if (traceMode) return;
    const canvas = decodedCanvasRef.current;
    if (!canvas) return;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (!decodedPixels) {
      ctx.clearRect(0, 0, size, size);
      return;
    }
    ctx.putImageData(grayscaleToImageData(decodedPixels, size), 0, 0);
  }, [decodedPixels, size, tlacOnlyMode, traceMode]);

  const handleSizeChange = (nextSize: number) => {
    if (!isPowerOfTwo(nextSize)) return;
    setTlacOnlyMode(false);
    setTraceMode(false);
    setSize(nextSize);
    setMaxDepth((d) => Math.min(d, Math.log2(nextSize)));
    setPixels(makeSample("shapes", nextSize));
  };

  const handleSelectSample = (kind: "flat" | "gradient" | "shapes" | "noise") => {
    setTlacOnlyMode(false);
    setPixels(makeSample(kind, size));
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setError(null);
      setTlacOnlyMode(false);
      setTraceMode(false);
      setLoadingLabel(`Loading ${file.name}...`);
      setIsProcessing(true);
      await yieldToPaint();

      const { gray, size: imgSize } = await fileToAutoSquareGrayscale(file);
      setSize(imgSize);
      setMaxDepth((d) => Math.min(d, Math.log2(imgSize)));
      setPixels(gray);

      if (!autoCompress) {
        setIsProcessing(false);
      }
    } catch (err) {
      setIsProcessing(false);
      setError(err instanceof Error ? err.message : "Failed to load image");
    } finally {
      e.target.value = "";
    }
  };

  const handleExportTlac = () => {
    if (!payload) return;
    const binary = serializeTlac(payload, { maxDepth, threshold });
    const blob = new Blob([binary as unknown as BlobPart], { type: "application/octet-stream" });
    const filename = `automaton-${payload.size}x${payload.size}-B${maxDepth}-eps${threshold}.tlac`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportTlac = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setError(null);
      setTraceMode(false);
      setLoadingLabel(`Importing & decoding ${file.name}...`);
      setIsProcessing(true);
      await yieldToPaint();

      const buffer = await file.arrayBuffer();
      const parsed = parseTlac(buffer);

      setAutoCompress(false);
      setTlacOnlyMode(true);
      setPixels(new Uint8Array(0));
      setSize(parsed.header.size);
      setMaxDepth(parsed.header.stackCap);
      setThreshold(parsed.header.threshold);
      setPayload(parsed.payload);
      setTlacHeader(parsed.header);
      setTlacFileInfo({
        name: file.name,
        fileBytes: file.size,
        source: "imported",
      });
      setEncodeMs(null);

      const d0 = performance.now();
      const restored = decode(parsed.payload);
      const d1 = performance.now();
      setDecodedPixels(restored);
      setDecodeMs(d1 - d0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import .tlac file");
    } finally {
      setIsProcessing(false);
      e.target.value = "";
    }
  };

  function grayscaleToBmpBlob(pixels: Uint8Array, size: number): Blob {
    // 8-bit indexed grayscale BMP:
    // 14-byte BITMAPFILEHEADER + 40-byte BITMAPINFOHEADER + 1024-byte palette (256 * 4)
    const fileHeaderSize = 14;
    const infoHeaderSize = 40;
    const paletteSize = 256 * 4;
    const pixelOffset = fileHeaderSize + infoHeaderSize + paletteSize;

    // BMP rows are padded to 4-byte boundaries
    const rowStride = (size + 3) & ~3;
    const pixelArraySize = rowStride * size;
    const totalFileSize = pixelOffset + pixelArraySize;

    const buffer = new ArrayBuffer(totalFileSize);
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);

    // BITMAPFILEHEADER
    view.setUint8(0, 0x42); // 'B'
    view.setUint8(1, 0x4d); // 'M'
    view.setUint32(2, totalFileSize, true);
    view.setUint32(6, 0, true); // reserved
    view.setUint32(10, pixelOffset, true);

    // BITMAPINFOHEADER
    view.setUint32(14, infoHeaderSize, true);
    view.setInt32(18, size, true); // width
    view.setInt32(22, size, true); // positive height = bottom-up row order
    view.setUint16(26, 1, true); // planes
    view.setUint16(28, 8, true); // 8 bits per pixel
    view.setUint32(30, 0, true); // BI_RGB (uncompressed)
    view.setUint32(34, pixelArraySize, true);
    view.setInt32(38, 2835, true); // ~72 DPI X
    view.setInt32(42, 2835, true); // ~72 DPI Y
    view.setUint32(46, 256, true); // colors used
    view.setUint32(50, 256, true); // important colors

    // Grayscale palette (B, G, R, Reserved)
    let offset = fileHeaderSize + infoHeaderSize;
    for (let i = 0; i < 256; i++) {
      bytes[offset++] = i;
      bytes[offset++] = i;
      bytes[offset++] = i;
      bytes[offset++] = 0;
    }

    // Pixel data (bottom-up scanlines)
    for (let y = 0; y < size; y++) {
      const srcRow = (size - 1 - y) * size;
      const dstRow = pixelOffset + y * rowStride;
      bytes.set(pixels.subarray(srcRow, srcRow + size), dstRow);
    }

    return new Blob([buffer], { type: "image/bmp" });
  }

  const handleExportBmp = () => {
    if (!decodedPixels || decodedPixels.length !== size * size) return;
    const blob = grayscaleToBmpBlob(decodedPixels, size);
    const baseName = tlacFileInfo?.name
      ? tlacFileInfo.name.replace(/\.tlac$/i, "")
      : `decoded-${size}x${size}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${baseName}.bmp`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const summary = useMemo(
    () => (payload && !tlacOnlyMode && !traceMode ? summarizePayload(payload) : null),
    [payload, tlacOnlyMode, traceMode]
  );

  const visibleRows = useMemo(() => {
    if (traceSteps.length === 0) return [];
    const start = Math.max(0, traceIndex - 2);
    const end = Math.min(traceSteps.length, traceIndex + 6);
    return traceSteps.slice(start, end);
  }, [traceSteps, traceIndex]);

  const ribbonSteps = useMemo(() => {
    if (traceSteps.length === 0) return [];
    const start = Math.max(0, traceIndex - 14);
    const end = Math.min(traceSteps.length, traceIndex + 15);
    return traceSteps.slice(start, end);
  }, [traceSteps, traceIndex]);

  return (
    <main className="relative min-h-screen bg-slate-950 text-slate-100 p-6">
      {isProcessing && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-xs p-6"
        >
          <div className="flex flex-col items-center gap-3 rounded-xl border border-slate-700 bg-slate-900 px-6 py-5 shadow-2xl text-center max-w-sm">
            <div className="h-7 w-7 rounded-full border-2 border-indigo-400 border-t-transparent animate-spin" />
            <div className="text-sm font-medium text-slate-100">{loadingLabel}</div>
            <div className="text-xs text-slate-400">
              {size}×{size} grid • Stack cap B={maxDepth}, ε={threshold}
            </div>
          </div>
        </div>
      )}

      <div className="max-w-7xl mx-auto space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-xl font-semibold">Two-Layer Automaton Image Compressor</h1>
            <p className="text-xs text-slate-400">
              Layer 1 PDA quadtree traversal + Layer 2 tANS/FSE entropy coding • Lossless .tlac round-trip
            </p>
          </div>

          <div className="flex items-center gap-2">
            {traceMode && (
              <button
                type="button"
                onClick={() => {
                  setIsPlayingTrace(false);
                  setTraceMode(false);
                }}
                className="rounded bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Back to Workbench
              </button>
            )}
            {tlacOnlyMode && !traceMode && (
              <button
                type="button"
                onClick={() => {
                  setTlacOnlyMode(false);
                  setPixels(makeSample("shapes", size));
                }}
                className="rounded bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Back to Encoder
              </button>
            )}
          </div>
        </header>

        {error && (
          <div className="rounded border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-sm text-rose-200">
            {error}
          </div>
        )}

        {traceMode ? (
          <section className="space-y-4 rounded-xl bg-slate-900/80 border border-slate-800 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  PDA Trace Workspace
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Grid {size}×{size} • Stack cap B={maxDepth}, threshold ε={threshold} • Step-by-step stack &amp; reconstruction
                </p>
              </div>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={highlightBlock}
                    onChange={(e) => setHighlightBlock(e.target.checked)}
                  />
                  Highlight block
                </label>
                <div className="text-xs font-mono text-slate-300">
                  Step {traceSteps.length > 0 ? traceIndex + 1 : 0} of {traceSteps.length}
                </div>
              </div>
            </div>

            {/* Scrubber & Transport */}
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-950/90 border border-slate-800 p-3">
              <button
                type="button"
                onClick={() => {
                  setIsPlayingTrace(false);
                  setTraceIndex(0);
                }}
                className="rounded bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs font-mono"
              >
                |&lt;
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlayingTrace(false);
                  setTraceIndex((i) => Math.max(0, i - 1));
                }}
                className="rounded bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs font-mono"
              >
                &lt;
              </button>
              <button
                type="button"
                onClick={() => setIsPlayingTrace((p) => !p)}
                className="rounded bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-medium"
              >
                {isPlayingTrace ? "Pause" : "Play"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlayingTrace(false);
                  setTraceIndex((i) => Math.min(traceSteps.length - 1, i + 1));
                }}
                className="rounded bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs font-mono"
              >
                &gt;
              </button>

              <select
                value={traceFps}
                onChange={(e) => setTraceFps(Number(e.target.value))}
                className="rounded bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono"
              >
                <option value={2}>2 steps/s</option>
                <option value={4}>4 steps/s</option>
                <option value={8}>8 steps/s</option>
                <option value={20}>20 steps/s</option>
              </select>

              <button
                type="button"
                onClick={() => {
                  setIsPlayingTrace(false);
                  setTraceIndex(Math.max(0, traceSteps.length - 1));
                }}
                className="rounded bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Show final image
              </button>

              <input
                type="range"
                min={0}
                max={Math.max(0, traceSteps.length - 1)}
                value={traceIndex}
                onChange={(e) => {
                  setIsPlayingTrace(false);
                  setTraceIndex(Number(e.target.value));
                }}
                className="flex-1 min-w-[160px]"
              />
            </div>

            {/* Symbol Ribbon */}
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-950/70 border border-slate-800/80 px-3 py-2 font-mono text-xs">
              {traceIndex > 14 && <span className="text-slate-500 pr-1">...</span>}
              {ribbonSteps.map((s) => {
                const idx = s.step - 1;
                const active = idx === traceIndex;
                return (
                  <button
                    key={s.step}
                    type="button"
                    onClick={() => {
                      setIsPlayingTrace(false);
                      setTraceIndex(idx);
                    }}
                    className={`h-6 w-6 rounded border text-[11px] font-semibold flex items-center justify-center ${symbolBadgeClass(
                      s.symbol
                    )} ${active ? "ring-2 ring-white scale-105" : "opacity-80 hover:opacity-100"}`}
                  >
                    {s.symbol}
                  </button>
                );
              })}
              {traceIndex + 15 < traceSteps.length && (
                <span className="text-slate-500 pl-1">...</span>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Progressive Canvas with Dimmed Untraced Original Underneath */}
              <div className="lg:col-span-4 space-y-2 rounded-lg bg-slate-950/90 border border-slate-800 p-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300">Progressive Reconstruction</span>
                  {activeTraceStep && (
                    <span className="font-mono text-slate-400">
                      {activeTraceStep.block.size}×{activeTraceStep.block.size} @ (
                      {activeTraceStep.block.x}, {activeTraceStep.block.y})
                    </span>
                  )}
                </div>

                <div className="relative w-full aspect-square rounded border border-slate-700 bg-slate-950 overflow-hidden [image-rendering:pixelated]">
                  <canvas
                    ref={traceOriginalCanvasRef}
                    aria-hidden="true"
                    className="absolute inset-0 h-full w-full grayscale contrast-75 brightness-50 opacity-45 pointer-events-none"
                  />
                  <canvas
                    ref={traceCanvasRef}
                    className="relative z-10 h-full w-full bg-transparent"
                  />
                </div>

                <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                  <span className="flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-xs bg-slate-500/40 border border-slate-500/60" />
                    Dimmed: untraced original
                  </span>
                  <span>Bright: traced</span>
                </div>
              </div>

              {/* Trace Table */}
              <div className="lg:col-span-8 overflow-x-auto rounded-lg bg-slate-950/90 border border-slate-800">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="py-2.5 px-3">Step</th>
                      <th className="py-2.5 px-3">Read</th>
                      <th className="py-2.5 px-3">Action</th>
                      <th className="py-2.5 px-3">Block</th>
                      <th className="py-2.5 px-3">Stack (Top First)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {visibleRows.map((row) => {
                      const isCurrent = row.step - 1 === traceIndex;
                      return (
                        <tr
                          key={row.step}
                          onClick={() => {
                            setIsPlayingTrace(false);
                            setTraceIndex(row.step - 1);
                          }}
                          className={`cursor-pointer transition-colors ${
                            isCurrent ? "bg-indigo-950/50" : "hover:bg-slate-900/70"
                          }`}
                        >
                          <td className="py-2 px-3 font-mono text-slate-300">{row.step}</td>
                          <td className="py-2 px-3">
                            <span
                              className={`inline-flex h-5 w-5 items-center justify-center rounded border font-mono text-[11px] font-semibold ${symbolBadgeClass(
                                row.symbol
                              )}`}
                            >
                              {row.symbol}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-200">{row.action}</td>
                          <td className="py-2 px-3 font-mono text-slate-300 whitespace-nowrap">
                            {row.block.size}×{row.block.size} at ({row.block.x}, {row.block.y})
                          </td>
                          <td className="py-2 px-3 font-mono">
                            <div className="flex flex-wrap items-center gap-1">
                              {row.stackTop.map((item, idx) => (
                                <span
                                  key={`${row.step}-${idx}`}
                                  className="rounded bg-slate-900 border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300"
                                >
                                  {item.size}@{item.x},{item.y}
                                </span>
                              ))}
                              {row.stackExtra > 0 && (
                                <span className="text-[10px] text-slate-500">+{row.stackExtra}</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        ) : tlacOnlyMode ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-6 space-y-3 rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Decoded Image
                </h2>
                <div className="flex items-center gap-3">
                  <span className="text-xs font-mono text-slate-400">
                    {size}×{size} • {decodeMs !== null ? `${decodeMs.toFixed(1)} ms` : "—"}
                  </span>
                  <button
                    type="button"
                    disabled={!decodedPixels}
                    onClick={handleExportBmp}
                    className="rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-2.5 py-1 text-xs font-medium text-white"
                  >
                    Export .bmp
                  </button>
                </div>
              </div>
              <canvas
                ref={decodedCanvasRef}
                className="w-full max-w-md mx-auto aspect-square rounded border border-slate-700 bg-black [image-rendering:pixelated]"
              />
            </section>

            <section className="lg:col-span-6 space-y-3 rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  .tlac Header &amp; File Size{" "}
                  {tlacFileInfo && (
                    <span className="text-slate-500 font-mono normal-case">
                      ({tlacFileInfo.name})
                    </span>
                  )}
                </h2>
                {tlacHeader && (
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-indigo-950/80 border border-indigo-500/30 text-indigo-300">
                    {tlacHeader.magic} v{tlacHeader.version}
                  </span>
                )}
              </div>

              {tlacHeader && tlacFileInfo ? (() => {
                const rawBytes = tlacHeader.size * tlacHeader.size;
                const diffBytes = tlacFileInfo.fileBytes - rawBytes;

                return (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono">
                    <div className="rounded bg-slate-950 border border-slate-800 p-2.5">
                      <div className="text-[10px] text-slate-500">Raw Grayscale</div>
                      <div className="text-slate-200">{formatBytes(rawBytes)}</div>
                    </div>
                    <div className="rounded bg-slate-950 border border-slate-800 p-2.5">
                      <div className="text-[10px] text-slate-500">Diff Size (TLAC − Raw)</div>
                      <div className={diffBytes <= 0 ? "text-emerald-300" : "text-amber-300"}>
                        {formatBytes(diffBytes, true)}
                      </div>
                    </div>
                    <div className="rounded bg-slate-950 border border-slate-800 p-2.5">
                      <div className="text-[10px] text-slate-500">TLAC Size</div>
                      <div className="text-indigo-300">{formatBytes(tlacFileInfo.fileBytes)}</div>
                    </div>
                    <div className="rounded bg-slate-950 border border-slate-800 p-2.5">
                      <div className="text-[10px] text-slate-500">Grid (k / Size)</div>
                      <div className="text-slate-200">
                        k={tlacHeader.k} ({tlacHeader.size}×{tlacHeader.size})
                      </div>
                    </div>
                    <div className="rounded bg-slate-950 border border-slate-800 p-2.5">
                      <div className="text-[10px] text-slate-500">Stack Cap / ε</div>
                      <div className="text-slate-200">
                        B={tlacHeader.stackCap} / ε={tlacHeader.threshold}
                      </div>
                    </div>
                    <div className="rounded bg-slate-950 border border-slate-800 p-2.5">
                      <div className="text-[10px] text-slate-500">Deferred / x₀</div>
                      <div className="text-slate-200">
                        m={tlacHeader.deferredPixelCount} / {tlacHeader.finalAnsState}
                      </div>
                    </div>
                  </div>
                );
              })() : null}

              <label className="block text-sm pt-2 border-t border-slate-800">
                <span className="text-slate-300">Import Another .tlac</span>
                <input
                  type="file"
                  accept=".tlac,.json,application/json,application/octet-stream"
                  onChange={handleImportTlac}
                  className="mt-1 block w-full text-xs text-slate-400 file:mr-2 file:rounded file:border-0 file:bg-emerald-600 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-emerald-500"
                />
              </label>
            </section>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Input & Parameters */}
            <section className="lg:col-span-3 space-y-4 rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Input &amp; Parameters
              </h2>

              <label className="block text-sm">
                <span className="text-slate-300">Grid Size (2^k × 2^k)</span>
                <select
                  value={size}
                  onChange={(e) => handleSizeChange(Number(e.target.value))}
                  className="mt-1 w-full rounded bg-slate-950 border border-slate-700 px-3 py-2 text-sm"
                >
                  {!(SIZES as readonly number[]).includes(size) && (
                    <option value={size}>
                      {size} × {size}
                    </option>
                  )}
                  {SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s} × {s}
                    </option>
                  ))}
                </select>
              </label>

              <div>
                <span className="block text-sm text-slate-300 mb-1.5">Samples</span>
                <div className="grid grid-cols-2 gap-2">
                  {(["flat", "gradient", "shapes", "noise"] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => handleSelectSample(kind)}
                      className="rounded bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 text-xs capitalize"
                    >
                      {kind}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block text-sm">
                <span className="text-slate-300">Upload Image</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
                  onChange={handleFileUpload}
                  className="mt-1 block w-full text-xs text-slate-400 file:mr-2 file:rounded file:border-0 file:bg-indigo-600 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-indigo-500"
                />
              </label>

              <label className="block text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-300">Stack Cap (B / Max Depth)</span>
                  <span className="font-mono text-indigo-300">{maxDepth}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.log2(size)}
                  value={maxDepth}
                  onChange={(e) => setMaxDepth(Number(e.target.value))}
                  className="mt-1 w-full"
                />
              </label>

              <label className="block text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-300">Threshold (ε)</span>
                  <span className="font-mono text-indigo-300">{threshold}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={255}
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  className="mt-1 w-full"
                />
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={autoCompress}
                  onChange={(e) => setAutoCompress(e.target.checked)}
                />
                Re-encode &amp; decode automatically
              </label>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void runEncodeAndDecode(pixels, maxDepth, threshold)}
                  className="flex-1 rounded bg-indigo-600 hover:bg-indigo-500 px-3 py-2 text-sm font-medium"
                >
                  Run
                </button>
                <button
                  type="button"
                  disabled={!payload}
                  onClick={handleExportTlac}
                  className="rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 px-3 py-2 text-sm"
                >
                  Export .tlac
                </button>
                <button
                  type="button"
                  disabled={!canTrace}
                  onClick={() => {
                    setTraceIndex(0);
                    setIsPlayingTrace(false);
                    setTraceMode(true);
                  }}
                  title={
                    size > MAX_TRACE_SIZE
                      ? `Trace is disabled for grids larger than ${MAX_TRACE_SIZE}×${MAX_TRACE_SIZE}`
                      : "Open PDA trace workspace"
                  }
                  className="w-full rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-2 text-sm font-medium border border-slate-700"
                >
                  {size > MAX_TRACE_SIZE ? `Trace (≤${MAX_TRACE_SIZE}px only)` : "Trace"}
                </button>
              </div>

              <label className="block text-sm pt-2 border-t border-slate-800">
                <span className="text-slate-300">Import &amp; Decode .tlac</span>
                <input
                  type="file"
                  accept=".tlac,.json,application/json,application/octet-stream"
                  onChange={handleImportTlac}
                  className="mt-1 block w-full text-xs text-slate-400 file:mr-2 file:rounded file:border-0 file:bg-emerald-600 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-emerald-500"
                />
              </label>
            </section>

            {/* [ Input ] [ Decoded ] / [ .tlac Header & File Info ] */}
            <section className="lg:col-span-5 space-y-4 rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Images &amp; .tlac Container
              </h2>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-300">
                    Input <span className="text-slate-500">({size}×{size} original)</span>
                  </div>
                  <canvas
                    ref={inputCanvasRef}
                    className="w-full aspect-square rounded border border-slate-700 bg-black [image-rendering:pixelated]"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-300">
                    Decoded <span className="text-slate-500">({size}×{size} reconstructed)</span>
                  </div>
                  <canvas
                    ref={decodedCanvasRef}
                    className="w-full aspect-square rounded border border-slate-700 bg-black [image-rendering:pixelated]"
                  />
                </div>

                <div className="col-span-2 space-y-2.5 rounded-lg border border-slate-800 bg-slate-950/90 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-medium text-slate-300">
                      .tlac Header &amp; File Size{" "}
                      {tlacFileInfo && (
                        <span className="text-slate-500 font-mono">
                          ({tlacFileInfo.source} • {tlacFileInfo.name})
                        </span>
                      )}
                    </div>
                    {tlacHeader && (
                      <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-indigo-950/80 border border-indigo-500/30 text-indigo-300">
                        {tlacHeader.magic} v{tlacHeader.version}
                      </span>
                    )}
                  </div>

                  {tlacHeader && tlacFileInfo ? (() => {
                    const rawBytes = tlacHeader.size * tlacHeader.size;
                    const diffBytes = tlacFileInfo.fileBytes - rawBytes;

                    return (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono">
                        <div className="rounded bg-slate-900 border border-slate-800 p-2">
                          <div className="text-[10px] text-slate-500">Raw Grayscale</div>
                          <div className="text-slate-200">{formatBytes(rawBytes)}</div>
                        </div>
                        <div className="rounded bg-slate-900 border border-slate-800 p-2">
                          <div className="text-[10px] text-slate-500">Diff Size (TLAC − Raw)</div>
                          <div className={diffBytes <= 0 ? "text-emerald-300" : "text-amber-300"}>
                            {formatBytes(diffBytes, true)}
                          </div>
                        </div>
                        <div className="rounded bg-slate-900 border border-slate-800 p-2">
                          <div className="text-[10px] text-slate-500">TLAC Size</div>
                          <div className="text-indigo-300">{formatBytes(tlacFileInfo.fileBytes)}</div>
                        </div>
                        <div className="rounded bg-slate-900 border border-slate-800 p-2">
                          <div className="text-[10px] text-slate-500">Grid (k / Size)</div>
                          <div className="text-slate-200">
                            k={tlacHeader.k} ({tlacHeader.size}×{tlacHeader.size})
                          </div>
                        </div>
                        <div className="rounded bg-slate-900 border border-slate-800 p-2">
                          <div className="text-[10px] text-slate-500">Stack Cap / ε</div>
                          <div className="text-slate-200">
                            B={tlacHeader.stackCap} / ε={tlacHeader.threshold}
                          </div>
                        </div>
                        <div className="rounded bg-slate-900 border border-slate-800 p-2">
                          <div className="text-[10px] text-slate-500">Deferred / x₀</div>
                          <div className="text-slate-200">
                            m={tlacHeader.deferredPixelCount} / {tlacHeader.finalAnsState}
                          </div>
                        </div>
                      </div>
                    );
                  })() : (
                    <p className="text-xs text-slate-500">
                      Run encode/decode or import a .tlac file to inspect its header and size.
                    </p>
                  )}
                </div>
              </div>
            </section>

            {/* Stream & Compression Metrics */}
            <section className="lg:col-span-4 space-y-4 rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Results &amp; Streams
              </h2>

              {summary ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-lg bg-slate-950 border border-slate-800 p-3">
                      <div className="text-[11px] text-slate-400">Ratio (vs 8-bit raw)</div>
                      <div className="text-lg font-mono font-semibold text-emerald-400">
                        {summary.compressionRatio.toFixed(2)}×
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950 border border-slate-800 p-3">
                      <div className="text-[11px] text-slate-400">Bits / Pixel</div>
                      <div className="text-lg font-mono font-semibold">
                        {summary.bitsPerPixel.toFixed(3)}
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950 border border-slate-800 p-3">
                      <div className="text-[11px] text-slate-400">Encoded Size</div>
                      <div className="text-sm font-mono">
                        {formatBytes(summary.totalEncodedBytes)} ({summary.totalEncodedBits.toLocaleString()} b)
                      </div>
                    </div>
                    <div className="rounded-lg bg-slate-950 border border-slate-800 p-3">
                      <div className="text-[11px] text-slate-400">Timing</div>
                      <div className="text-xs font-mono space-y-0.5">
                        <div>enc: {encodeMs !== null ? `${encodeMs.toFixed(1)} ms` : "—"}</div>
                        <div>dec: {decodeMs !== null ? `${decodeMs.toFixed(1)} ms` : "—"}</div>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {summary.streams.map((st) => {
                      const pct =
                        summary.totalEncodedBits > 0
                          ? (st.encodedBits / summary.totalEncodedBits) * 100
                          : 0;
                      return (
                        <div
                          key={st.key}
                          className="rounded-lg bg-slate-950/80 border border-slate-800 p-3 text-xs space-y-1"
                        >
                          <div className="flex justify-between font-medium">
                            <span>{st.label}</span>
                            <span className="font-mono text-slate-300">
                              {st.encodedBits.toLocaleString()} b ({pct.toFixed(1)}%)
                            </span>
                          </div>
                          <div className="flex justify-between text-[11px] text-slate-500 font-mono">
                            <span>symbols: {st.totalPayload}</span>
                            <span>distinct: {st.distinctSymbols}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <p className="text-xs text-slate-500">Run encode/decode to inspect stream stats.</p>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  );
}
