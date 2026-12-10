import { imageDimensionsFromData } from "image-dimensions";
import type { Pixels } from "./arrays.ts";
import { sniff, type ReadMode } from "./container.ts";
import { kernelReady } from "./dsp.ts";
import { t } from "./i18n.ts";
import { FROM_LUMA, RAMP, luma } from "./palette.ts";
import { MAX_IMAGE_BYTES, indexedPng, inspectPng, pngDimensions, readIndexedRamp, readRgb16, readRgbaPng, rgb16Png, validSize, type PngInfo } from "./png.ts";
import { BANDS, DEFAULT_SR, MAX_PIXELS, MAX_SAMPLES, fitImageFrames, maxFramesFor, paramsForImage, type Meta, type Spectrum } from "./spectrum.ts";
import { hopOfWin, stepsOf } from "./params.ts";
import { decodeStub, stubFits, stubLuma, stubRows, type StubInfo } from "./stub.ts";

const FORMAT_VERSION = 4;
const PRECISION_VERSION = 5;
const MAX_IMAGE_HEADER = 1024 * 1024;
const MAX_CANVAS_SIDE = 16_384;
const TRANSPOSE_ROWS = 16;

export { MAX_IMAGE_BYTES } from "./png.ts";

export function metaToText(meta: Meta): string {
  return JSON.stringify([
    meta.precision ? PRECISION_VERSION : FORMAT_VERSION,
    meta.sr,
    meta.win,
    meta.hop,
    meta.frames,
    meta.bins,
    meta.samples,
    meta.bits,
    Math.round(meta.ref * 10) / 10,
    meta.exact ? 1 : 0,
  ]);
}

const LEVEL_BITS = [0, 2, 4, 8] as const;

function sanitize(m: {
  sr: number;
  win: number;
  hop: number;
  frames: number;
  bins: number;
  samples: number;
  bits: number;
  ref: number;
  exact: boolean;
  precision?: true;
}): Meta | null {
  const { sr, win, hop, frames, bins, samples, bits, ref, exact } = m;
  const ints = [sr, win, hop, frames, bins, samples, bits];
  if (!ints.every(Number.isInteger)) return null;
  if (!Number.isFinite(ref)) return null;
  if ((win & (win - 1)) !== 0 || win < 256 || win > 4096) return null;
  if (sr <= 0 || sr > 96_000) return null;
  if (hop < 1 || hop > win) return null;
  if (bins < 2 || bins > win / 2 + 1) return null;
  if (frames < 1 || frames > maxFramesFor(bins, exact ? BANDS : 1)) return null;
  const last = (frames - 1) * hop;
  if (samples < 0 || samples > Math.min(MAX_SAMPLES, last + win)) return null;
  if (!LEVEL_BITS.includes(bits as (typeof LEVEL_BITS)[number])) return null;
  if (m.precision && (!exact || bits !== 0)) return null;
  return { sr, win, hop, frames, bins, samples, bits, ref, exact, ...(m.precision ? { precision: true } : {}) };
}

export function textToMeta(text: string): Meta | null {
  try {
    const v: unknown = JSON.parse(text);
    if (!Array.isArray(v)) return null;
    const ver = v[0];
    if (ver !== FORMAT_VERSION && ver !== PRECISION_VERSION) return null;
    if (v.length < 10) return null;
    const n = (v as unknown[]).slice(1, 10);
    if (!n.every((x): x is number => typeof x === "number")) return null;
    const [sr, win, hop, frames, bins, samples, bits, ref, exact] = n;
    if (exact !== 0 && exact !== 1) return null;
    return sanitize({
      sr: sr!,
      win: win!,
      hop: hop!,
      frames: frames!,
      bins: bins!,
      samples: samples!,
      bits: bits!,
      ref: ref!,
      exact: exact === 1,
      ...(ver === PRECISION_VERSION ? { precision: true } : {}),
    });
  } catch {
    return null;
  }
}

export function metaFromName(name: string): Meta | null {
  const m =
    /_SR(\d+)_N(\d+)_H(\d+)_F(\d+)_L(\d+)_B(\d+)(?:_P16_R(-?\d+))?\.(?:png|jpe?g|jpe|webp)$/i.exec(
      name,
    );
  if (!m) return null;
  const [sr, win, hop, frames, samples, bits] = [1, 2, 3, 4, 5, 6].map(i => Number(m[i]));
  return sanitize({
    sr: sr!,
    win: win!,
    hop: Math.min(win!, hop!),
    frames: frames!,
    bins: win! / 2 + 1,
    samples: samples!,
    bits: bits!,
    ref: m[7] === undefined ? 0 : Number(m[7]) / 10,
    exact: bits === 0,
    ...(m[7] === undefined ? {} : { precision: true }),
  });
}

const FOREIGN_FRAMES = 6000;

function winFromBins(bins: number): number {
  const raw = Math.max(2, (bins - 1) * 2);
  let win = 256;
  while (win * 2 <= Math.min(raw, 4096)) win *= 2;
  return win;
}

export function metaFromGeometry(frames: number, bins: number, exact: boolean, bits: number): Meta {
  const win = winFromBins(bins);
  const rows = Math.max(2, Math.min(bins, win / 2 + 1));
  const hop = hopOfWin(win);
  const count = fitImageFrames(frames, rows, hop, exact);
  return {
    sr: 8000,
    win,
    hop,
    frames: count,
    bins: rows,
    samples: count * hop,
    bits,
    ref: 0,
    exact,
  };
}

const PHASE_R2_LO = 96 * 96;
const PHASE_R2_HI = 160 * 160;
const RAMP_TOL = 32;

export function recognizeExact(pixels: Pixels, w: number, h: number): boolean {
  if (w < 4 || h < 8) return false;
  const rows = Math.floor(h / 2);
  const stepX = Math.max(1, Math.floor(w / 48));
  const stepY = Math.max(1, Math.floor(rows / 24));
  let okPhase = 0;
  let totalPhase = 0;
  let okRamp = 0;
  let totalRamp = 0;
  for (let y = 0; y < rows; y += stepY) {
    for (let x = 0; x < w; x += stepX) {
      const top = (y * w + x) * 4;
      const g = pixels[top + 1]!;
      totalRamp++;
      if (
        Math.abs(pixels[top]! - RAMP[g * 3]!) <= RAMP_TOL &&
        Math.abs(pixels[top + 2]! - RAMP[g * 3 + 2]!) <= RAMP_TOL
      )
        okRamp++;

      const p = ((rows + y) * w + x) * 4;
      totalPhase++;
      if (pixels[p + 2]! > 48) continue;
      const cr = pixels[p]! - 127.5;
      const cs = pixels[p + 1]! - 127.5;
      const rad2 = cr * cr + cs * cs;
      if (rad2 < PHASE_R2_LO || rad2 > PHASE_R2_HI) continue;
      okPhase++;
    }
  }
  return (
    okPhase >= 12 &&
    okPhase / Math.max(1, totalPhase) >= 0.55 &&
    okRamp / Math.max(1, totalRamp) >= 0.55
  );
}

function surface(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
  if (!ctx) throw new Error("Offscreen canvas unavailable");
  return { canvas, ctx };
}

const cellLo = (i: number, scale: number, n: number): number =>
  Math.min(n - 1, Math.floor(i * scale));

const cellHi = (i: number, scale: number, n: number, lo: number): number =>
  Math.min(n, Math.max(lo + 1, Math.ceil((i + 1) * scale)));

const channel = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

export function sampleLevels(
  data: Pixels,
  width: number,
  rowTop: number,
  rowCount: number,
  frames: number,
  bins: number,
): Uint8Array {
  const out = new Uint8Array(frames * bins);
  const sx = width / frames;
  const sy = rowCount / bins;
  if (sx === 1 && sy === 1) {
    for (let f = 0; f < frames; f++) {
      for (let b = 0; b < bins; b++) {
        const p = ((rowTop + bins - b - 1) * width + f) * 4;
        const r = data[p]!;
        const g = data[p + 1]!;
        const blue = data[p + 2]!;
        out[f * bins + b] = r === RAMP[g * 3] && blue === RAMP[g * 3 + 2]
          ? g
          : FROM_LUMA[luma(r, g, blue)]!;
      }
    }
    return out;
  }
  for (let f = 0; f < frames; f++) {
    const x0 = cellLo(f, sx, width);
    const x1 = cellHi(f, sx, width, x0);
    for (let b = 0; b < bins; b++) {
      const y0 = cellLo(b, sy, rowCount);
      const y1 = cellHi(b, sy, rowCount, y0);
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        const imgRow = rowTop + rowCount - 1 - y;
        for (let x = x0; x < x1; x++) {
          const p = (imgRow * width + x) * 4;
          sum += luma(data[p]!, data[p + 1]!, data[p + 2]!);
          n++;
        }
      }
      out[f * bins + b] = FROM_LUMA[Math.round(sum / Math.max(1, n)) & 255]!;
    }
  }
  return out;
}

export function samplePhase(
  data: Pixels,
  width: number,
  rowTop: number,
  rowCount: number,
  frames: number,
  bins: number,
): { cos: Uint8Array; sin: Uint8Array; w: Uint8Array; reliability: number } {
  const cos = new Uint8Array(frames * bins);
  const sin = new Uint8Array(frames * bins);
  const w = new Uint8Array(frames * bins);
  const sx = width / frames;
  const sy = rowCount / bins;
  let sumLen = 0;
  let cells = 0;
  for (let f = 0; f < frames; f++) {
    const x0 = cellLo(f, sx, width);
    const x1 = cellHi(f, sx, width, x0);
    for (let b = 0; b < bins; b++) {
      const y0 = cellLo(b, sy, rowCount);
      const y1 = cellHi(b, sy, rowCount, y0);
      let sc = 0;
      let ss = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        const imgRow = rowTop + rowCount - 1 - y;
        for (let x = x0; x < x1; x++) {
          const p = (imgRow * width + x) * 4;
          sc += data[p]! - 127.5;
          ss += data[p + 1]! - 127.5;
          n++;
        }
      }
      const cr = sc / n;
      const cs = ss / n;
      const h = Math.sqrt(cr * cr + cs * cs);
      sumLen += h;
      cells++;
      w[f * bins + b] = Math.min(255, Math.round((h / 127.5) * 255));
      const k = n === 1 ? 1 : h > 1e-6 ? 127.5 / h : 0;
      cos[f * bins + b] = channel(cr * k + 127.5);
      sin[f * bins + b] = channel(cs * k + 127.5);
    }
  }
  return { cos, sin, w, reliability: cells > 0 ? sumLen / cells / 127.5 : 0 };
}

function rescaled(meta: Meta, width: number, rows: number): Meta {
  const win = winFromBins(Math.min(meta.bins, rows));
  const bins = Math.max(2, Math.min(meta.bins, rows, win / 2 + 1));
  const hop = Math.max(
    1,
    Math.min(win / 2, Math.round(meta.samples / Math.max(1, width))),
  );
  const frames = fitImageFrames(Math.round(meta.samples / hop), bins, hop, meta.exact);
  return { ...meta, frames, bins, win, hop, samples: Math.min(meta.samples, frames * hop) };
}

export interface Decoded {
  spec: Spectrum;
  mode: ReadMode;
  guessed: boolean;
}

export const READ_TUNE = {
  phaseReliable: 0.5,
  phaseReliableJpeg: 0.3,
  phaseAnchor: 0.15,
};

function stubFromRows(
  width: number,
  height: number,
  at: (x: number, y: number) => number,
): StubInfo | null {
  for (let rows = stubRows(); rows >= 2; rows--) {
    if (height <= rows) continue;
    const prof: number[] = [];
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let y = height - rows; y < height; y++) s += at(x, y);
      prof.push(s / rows);
    }
    const info = decodeStub(prof);
    if (info) return info;
  }
  return null;
}

function stubFromPixels(pixels: Pixels, w: number, h: number): StubInfo | null {
  return stubFromRows(w, h, (x, y) => {
    const p = (y * w + x) * 4;
    return 0.299 * pixels[p]! + 0.587 * pixels[p + 1]! + 0.114 * pixels[p + 2]!;
  });
}

function fromIndexed(
  idx: NonNullable<Awaited<ReturnType<typeof readIndexedRamp>>>,
  meta: Meta | null,
): Decoded | null {
  const { width, height } = idx;
  const intact = meta !== null && width === meta.frames && (
    height === meta.bins || height === meta.bins + stubRows()
  );
  if (meta && !intact) return null;
  const stub = intact ? null : stubFromRows(width, height, (x, y) => idx.levels[y * width + x]!);
  const rows = stub ? Math.max(1, height - stubRows()) : height;
  const decoded = meta ?? (stub ? paramsForImage(stub.width, stub.win / 2 + 1, stub.sr, 8, 0, false) :
    metaFromGeometry(width, rows, false, 8));
  const { frames, bins } = decoded;
  const levels = new Uint8Array(frames * bins);
  const sx = width / frames;
  const bandRows = intact ? bins : rows;
  const sy = bandRows / bins;
  if (frames === width && bins === bandRows) {
    for (let y = 0; y < bins; y++) {
      const start = y * width;
      let i = bins - 1 - y;
      for (let x = 0; x < width; x++, i += bins) levels[i] = idx.levels[start + x]!;
    }
  } else {
    for (let f = 0; f < frames; f++) {
      const x0 = cellLo(f, sx, width);
      const x1 = cellHi(f, sx, width, x0);
      for (let b = 0; b < bins; b++) {
        const y0 = cellLo(b, sy, bandRows);
        const y1 = cellHi(b, sy, bandRows, y0);
        let sum = 0;
        for (let y = y0; y < y1; y++) {
          const start = (bandRows - 1 - y) * width;
          for (let x = x0; x < x1; x++) sum += idx.levels[start + x]!;
        }
        levels[f * bins + b] = Math.round(sum / ((x1 - x0) * (y1 - y0)));
      }
    }
  }
  return {
    spec: { meta: decoded, levels, phaseCos: null, phaseSin: null },
    mode: stub ? "degraded" : "compact",
    guessed: !meta && !stub,
  };
}

async function bitmapPixels(file: Blob) {
  const bitmap = await createImageBitmap(file, { colorSpaceConversion: "none" }).catch(cause => {
    throw new Error(t("errImageDecode"), { cause });
  });
  try {
    const { width, height } = bitmap;
    if (!validSize(width, height)) throw new Error(t("errImageDimensions"));
    const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)), MAX_CANVAS_SIDE / Math.max(width, height));
    const w = Math.max(1, Math.floor(width * scale));
    const h = Math.max(1, Math.floor(height * scale));
    const { canvas, ctx } = surface(w, h);
    try {
      ctx.drawImage(bitmap, 0, 0, w, h);
      return { width: w, height: h, pixels: ctx.getImageData(0, 0, w, h).data as Pixels };
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    bitmap.close();
  }
}

async function fromPrecision(info: PngInfo, meta: Meta): Promise<Decoded | null> {
  const { frames, bins } = meta;
  if (info.width !== frames || (info.height !== bins && info.height !== bins + stubRows())) return null;
  const pixels = await readRgb16(info);
  if (!pixels) return null;

  const levels = new Uint8Array(frames * bins);
  const low = new Uint8Array(levels.length);
  const angle = new Uint16Array(levels.length);
  const stride = frames * 6;
  for (let top = 0; top < bins; top += TRANSPOSE_ROWS) {
    const bottom = Math.min(bins, top + TRANSPOSE_ROWS);
    for (let frame = 0; frame < frames; frame++) {
      let at = top * stride + frame * 6;
      let i = frame * bins + bins - 1 - top;
      for (let y = top; y < bottom; y++, at += stride, i--) {
        const g = pixels[at + 2]!;
        if (pixels[at] !== RAMP[g * 3] || pixels[at + 4] !== RAMP[g * 3 + 2]) return null;
        levels[i] = g;
        low[i] = pixels[at + 3]!;
        angle[i] = (pixels[at + 1]! << 8) | pixels[at + 5]!;
      }
    }
  }
  return { spec: { meta, levels, phaseCos: null, phaseSin: null, precision: { low, angle } }, mode: "exact", guessed: false };
}

export async function imageToSpectrum(file: Blob, fileName: string): Promise<Decoded> {
  if (file.size > MAX_IMAGE_BYTES) throw new Error(t("errImage"));
  const head = new Uint8Array(await file.slice(0, 33).arrayBuffer());
  const container = sniff(head);
  if (container === "?") throw new Error(t("errImageType"));
  const dims = container === "png" ? pngDimensions(head) : imageDimensionsFromData(
    new Uint8Array(await file.slice(0, MAX_IMAGE_HEADER).arrayBuffer()),
  );
  if (!dims || dims.width < 1 || dims.height < 1) throw new Error(t("errImageDecode"));
  if (!validSize(dims.width, dims.height)) throw new Error(t("errImageDimensions"));
  await kernelReady();
  let meta = metaFromName(fileName);
  let rgba: Awaited<ReturnType<typeof bitmapPixels>> | null = null;
  if (container === "png") {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const png = inspectPng(bytes);
    if (!png) throw new Error(t("errImageDecode"));
    meta = textToMeta(png.meta ?? "") ?? meta;
    if (meta?.precision) {
      const decoded = await fromPrecision(png, meta);
      if (decoded) return decoded;
    } else if (meta?.exact) {
      const pixels = await readRgbaPng(png);
      if (pixels) rgba = { ...dims, pixels };
    } else {
      const indexed = await readIndexedRamp(png);
      if (indexed) {
        const decoded = fromIndexed(indexed, meta);
        if (decoded) return decoded;
      }
    }
  }
  const { pixels, width: w, height } = rgba ?? await bitmapPixels(file);
  const preciseHeight = meta?.precision && w === meta.frames &&
      (height === meta.bins || height === meta.bins + stubRows()) ? meta.bins : 0;
  const stub = preciseHeight ? null : stubFromPixels(pixels, w, height);
  const h = preciseHeight || (stub
    ? Math.max(2, height - Math.max(1, Math.round((stubRows() * w) / stub.width))) : height);

  if (meta?.precision) {
    const next = w === meta.frames && h === meta.bins ? meta : rescaled(meta, w, h);
    const levels = sampleLevels(pixels, w, 0, h, next.frames, next.bins);
    return { spec: { meta: next, levels, phaseCos: null, phaseSin: null }, mode: "degraded", guessed: false };
  }

  if (stub && (!stub.exact || h >= BANDS) && (meta === null || w < stub.width * 0.95)) {
    const bins0 = stub.win / 2 + 1;
    const hop = hopOfWin(stub.win);
    const frames0 = fitImageFrames(stub.width, bins0, hop, stub.exact);
    const meta0: Meta = {
      sr: stub.sr,
      win: stub.win,
      hop,
      frames: frames0,
      bins: bins0,
      samples: frames0 * hop,
      bits: stub.exact ? 0 : 8,
      ref: meta?.ref ?? 0,
      exact: stub.exact,
    };
    if (stub.exact) {
      const bandRows = Math.max(1, Math.floor(h / BANDS));
      const levels = sampleLevels(pixels, w, 0, bandRows, frames0, bins0);
      const ph = samplePhase(pixels, w, bandRows, bandRows, frames0, bins0);
      const scaled = w < stub.width * 0.95;
      const th = scaled ? READ_TUNE.phaseReliable : READ_TUNE.phaseReliableJpeg;
      const strong = ph.reliability >= th;
      const weak =
        !strong && w >= stub.width * 0.6 && ph.reliability >= READ_TUNE.phaseAnchor;
      const keep = strong || weak;
      return {
        spec: {
          meta: meta0,
          levels,
          phaseCos: keep ? ph.cos : null,
          phaseSin: keep ? ph.sin : null,
          phaseW: keep ? ph.w : null,
          phaseWeak: weak,
        },
        mode: "degraded",
        guessed: false,
      };
    }
    return {
      spec: {
        meta: meta0,
        levels: sampleLevels(pixels, w, 0, h, frames0, bins0),
        phaseCos: null,
        phaseSin: null,
      },
      mode: "degraded",
      guessed: false,
    };
  }

  let m0 = meta;
  if (m0 === null && recognizeExact(pixels, w, h)) {
    m0 = metaFromGeometry(w, Math.floor(h / 2), true, 0);
  }

  const known = m0 !== null;
  const exact = m0 !== null && m0.exact && h >= BANDS;
  const bandRows = exact ? Math.max(1, Math.floor(h / BANDS)) : h;
  const intact = m0 !== null && w === m0.frames && bandRows === m0.bins;

  if (exact && m0) {
    const next = intact ? m0 : rescaled(m0, w, bandRows);
    const levels = sampleLevels(pixels, w, 0, bandRows, next.frames, next.bins);
    const ph = samplePhase(pixels, w, bandRows, bandRows, next.frames, next.bins);
    const strong = ph.reliability >= READ_TUNE.phaseReliable;
    const weak =
      !strong && w >= m0.frames * 0.6 && ph.reliability >= READ_TUNE.phaseAnchor;
    const keep = strong || weak;
    const mode: ReadMode = intact ? "exact" : "degraded";
    return {
      spec: {
        meta: next,
        levels,
        phaseCos: keep ? ph.cos : null,
        phaseSin: keep ? ph.sin : null,
        phaseW: keep ? ph.w : null,
        phaseWeak: weak,
      },
      mode,
      guessed: !known,
    };
  }

  const frames = m0 !== null ? Math.min(w, m0.frames) : Math.min(w, FOREIGN_FRAMES);
  const rows = Math.max(2, Math.min(intact && m0 ? m0.bins : bandRows, 1025));
  let next: Meta;
  if (m0 !== null && !m0.exact) {
    next = intact ? m0 : rescaled(m0, w, bandRows);
  } else {
    next = paramsForImage(frames, rows, DEFAULT_SR, 8, 0, false);
  }

  const levels = sampleLevels(pixels, w, 0, bandRows, next.frames, next.bins);

  const mode: ReadMode = !known ? "foreign" : intact ? "compact" : "degraded";
  return {
    spec: { meta: next, levels, phaseCos: null, phaseSin: null },
    mode,
    guessed: false,
  };
}

function precisionPng(spec: Spectrum, precision: NonNullable<Spectrum["precision"]>): Promise<Blob> {
  const { frames, bins, sr, win } = spec.meta;
  const stub = stubFits(frames) ? stubLuma(frames, sr, win, false) : null;
  const height = bins + (stub ? stubRows() : 0);
  return rgb16Png(frames, height, metaToText(spec.meta), (y, row) => {
    const bin = bins - 1 - y;
    for (let frame = 0; frame < frames; frame++) {
      const p = frame * 6;
      if (bin >= 0) {
        const i = frame * bins + bin;
        const g = spec.levels[i]!;
        const a = precision.angle[i]!;
        row[p] = RAMP[g * 3]!;
        row[p + 1] = a >>> 8;
        row[p + 2] = g;
        row[p + 3] = precision.low[i]!;
        row[p + 4] = RAMP[g * 3 + 2]!;
        row[p + 5] = a;
      } else {
        const value = stub![frame]!;
        row.fill(value, p, p + 6);
      }
    }
  });
}

async function compactPng(spec: Spectrum): Promise<Blob> {
  const { meta, levels } = spec;
  const steps = stepsOf(meta.bits);
  const depth = steps <= 1 ? 1 : steps <= 3 ? 2 : steps <= 15 ? 4 : 8;
  const count = 1 << depth;

  const palette = new Uint8Array(count * 3);
  for (let q = 0; q < count; q++) {
    const c = Math.min(255, Math.round((Math.min(q, steps) * 255) / steps)) * 3;
    palette[q * 3] = RAMP[c]!;
    palette[q * 3 + 1] = RAMP[c + 1]!;
    palette[q * 3 + 2] = RAMP[c + 2]!;
  }

  const { frames, bins } = meta;
  const stub = stubFits(frames) ? stubLuma(frames, meta.sr, meta.win, false) : null;
  const rows = stub ? stubRows() : 0;
  const packed = new Uint8Array(frames * (bins + rows));
  for (let row = 0; row < bins; row++) {
    const b = bins - 1 - row;
    const at = row * frames;
    for (let f = 0; f < frames; f++)
      packed[at + f] = Math.round((levels[f * bins + b]! * steps) / 255);
  }
  if (stub) {
    const dark = 0;
    const light = steps;
    for (let i = 0; i < rows * frames; i++)
      packed[bins * frames + i] = stub[i % frames]! > 125 ? light : dark;
  }

  const bytes = await indexedPng(
    packed,
    frames,
    bins + rows,
    depth,
    palette,
    metaToText(meta),
  );
  return new Blob([bytes], { type: "image/png" });
}

export async function spectrumToPng(spec: Spectrum): Promise<Blob> {
  await kernelReady();
  if (spec.precision) return precisionPng(spec, spec.precision);
  if (spec.meta.exact) throw new Error("The spectrum has no 16-bit phase data");
  return compactPng(spec);
}
