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

export default function HomePage() {
  const [size, setSize] = useState<number>(128);
  const [maxDepth, setMaxDepth] = useState<number>(6);
  const [threshold, setThreshold] = useState<number>(10);
  const [autoCompress, setAutoCompress] = useState<boolean>(true);
  const [tlacOnlyMode, setTlacOnlyMode] = useState<boolean>(false);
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

  const inputCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const decodedCanvasRef = useRef<HTMLCanvasElement | null>(null);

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
    if (autoCompress && !tlacOnlyMode) {
      void runEncodeAndDecode(pixels, maxDepth, threshold);
    }
  }, [pixels, maxDepth, threshold, autoCompress, tlacOnlyMode]);

  useEffect(() => {
    if (tlacOnlyMode) return;
    const canvas = inputCanvasRef.current;
    if (!canvas) return;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.putImageData(grayscaleToImageData(pixels, size), 0, 0);
  }, [pixels, size, tlacOnlyMode]);

  useEffect(() => {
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
  }, [decodedPixels, size, tlacOnlyMode]);

  const handleSizeChange = (nextSize: number) => {
    if (!isPowerOfTwo(nextSize)) return;
    setTlacOnlyMode(false);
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

  const summary = useMemo(
    () => (payload && !tlacOnlyMode ? summarizePayload(payload) : null),
    [payload, tlacOnlyMode]
  );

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
          {tlacOnlyMode && (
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
        </header>

        {error && (
          <div className="rounded border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-sm text-rose-200">
            {error}
          </div>
        )}

        {tlacOnlyMode ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-6 space-y-3 rounded-xl bg-slate-900/80 border border-slate-800 p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Decoded Image
                </h2>
                <span className="text-xs font-mono text-slate-400">
                  {size}×{size} • {decodeMs !== null ? `${decodeMs.toFixed(1)} ms` : "—"}
                </span>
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

              <div className="flex gap-2 pt-1">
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
