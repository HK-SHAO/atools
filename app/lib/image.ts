import { imageDimensionsFromData } from "image-dimensions";
import type { Pixels } from "./arrays.ts";
import { readCues, writeCues } from "./compact-cues.ts";
import { sniff, type ReadMode } from "./container.ts";
import { kernelReady } from "./dsp.ts";
import { exportId } from "./export-id.ts";
import { makeExportSignature, MIN_SIGNATURE_WIDTH, SIGNATURE_INK, signatureDividerRows, signatureRows, signatureTicketOffset } from "./export-signature.ts";
import { t } from "./i18n.ts";
import { FROM_LUMA, RAMP, luma } from "./palette.ts";
import { MAX_IMAGE_BYTES, indexedPng, inspectPng, phaseSeal, pngDimensions, readIndexedRamp, readRgb16, readRgbaPng, rgb16Png, validSize, type PngInfo } from "./png.ts";
import { BANDS, DEFAULT_SR, MAX_PIXELS, MAX_SAMPLES, fitImageFrames, maxFramesFor, paramsForImage, type Meta, type Spectrum } from "./spectrum.ts";
import { hopOfWin, stepsOf } from "./params.ts";
import { decodeStub, stubFits, stubInsetLuma, stubLuma, stubRows, stubSupportsRate, type StubInfo } from "./stub.ts";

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

function filenameParameters(name: string): { meta: Meta; recordedBins: boolean; signed: boolean } | null {
  const m =
    /_SR(\d+)_N(\d+)_H(\d+)_F(\d+)_L(\d+)_B(\d+)(?:_P16_R(-?\d+)|_K(\d+)_R(-?\d+))?(_M2)?\.(?:png|jpe?g|jpe|webp)$/i.exec(
      name,
    );
  if (!m) return null;
  const [sr, win, hop, frames, samples, bits] = [1, 2, 3, 4, 5, 6].map(i => Number(m[i]));
  const exact = bits === 0;
  if (exact && m[8] !== undefined) return null;
  const meta = sanitize({
    sr: sr!,
    win: win!,
    hop: Math.min(win!, hop!),
    frames: frames!,
    bins: m[8] === undefined ? win! / 2 + 1 : Number(m[8]),
    samples: samples!,
    bits: bits!,
    ref: Number(m[7] ?? m[9] ?? 0) / 10,
    exact,
    ...(m[7] === undefined ? {} : { precision: true }),
  });
  return meta && { meta, recordedBins: exact || m[8] !== undefined, signed: m[10] !== undefined };
}

export const metaFromName = (name: string): Meta | null => filenameParameters(name)?.meta ?? null;

export function imageLayout(frames: number): { width: number; repeat: number; rows: number } {
  const repeat = Math.ceil(MIN_SIGNATURE_WIDTH / frames);
  const width = frames * repeat;
  return { width, repeat, rows: signatureRows(width) };
}

function nativeRepeat(width: number, height: number, frames: number, rows: number): number {
  const layout = imageLayout(frames);
  const ticket = stubRows();
  const branded = rows + layout.rows;
  const cropped = height === rows || height === rows + ticket;
  if (width === layout.width && (cropped || height === branded || height === branded + ticket)) return layout.repeat;
  return width === frames && cropped ? 1 : 0;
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
        pixels[top + 3]! >= 128 &&
        Math.abs(pixels[top]! - RAMP[g * 3]!) <= RAMP_TOL &&
        Math.abs(pixels[top + 2]! - RAMP[g * 3 + 2]!) <= RAMP_TOL
      )
        okRamp++;

      const p = ((rows + y) * w + x) * 4;
      totalPhase++;
      if (pixels[p + 3]! < 128 || pixels[p + 2]! > 48) continue;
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

function checkResampleWork(width: number, rows: number, frames: number, bins: number): void {
  const combinedArea = Math.max(width, frames) * Math.max(rows, bins);
  if (combinedArea > 2 * MAX_PIXELS) throw new Error(t("errImageGeometry"));
}

function samplingAxis(source: number, target: number): { starts: Float64Array; span: number } {
  const scale = source / target;
  return {
    starts: Float64Array.from({ length: target }, (_, i) =>
      scale >= 1 ? i * scale : Math.min(source - 1, Math.max(0, (i + 0.5) * scale - 0.5))),
    span: Math.max(1, scale),
  };
}

const channel = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

const onRamp = (r: number, g: number, b: number): boolean =>
  r === RAMP[g * 3] && b === RAMP[g * 3 + 2];

const pixelLevel = (r: number, g: number, b: number): number =>
  onRamp(r, g, b) ? g : FROM_LUMA[luma(r, g, b)]!;

const visibleLuma = (data: Pixels, p: number): number =>
  luma(data[p]!, data[p + 1]!, data[p + 2]!) * data[p + 3]! / 255;

export function sampleLevels(
  data: Pixels,
  width: number,
  rowTop: number,
  rowCount: number,
  frames: number,
  bins: number,
): Uint8Array {
  checkResampleWork(width, rowCount, frames, bins);
  const out = new Uint8Array(frames * bins);
  const sx = width / frames;
  const sy = rowCount / bins;
  if (sx === 1 && sy === 1) {
    for (let f = 0; f < frames; f++) {
      for (let b = 0; b < bins; b++) {
        const p = ((rowTop + bins - b - 1) * width + f) * 4;
        out[f * bins + b] = data[p + 3] === 255 ? pixelLevel(data[p]!, data[p + 1]!, data[p + 2]!) :
          FROM_LUMA[channel(visibleLuma(data, p))]!;
      }
    }
    return out;
  }
  const h = samplingAxis(width, frames);
  const v = samplingAxis(rowCount, bins);
  const area = h.span * v.span * 255;
  for (let f = 0; f < frames; f++) {
    const left = h.starts[f]!;
    const right = Math.min(width, left + h.span);
    for (let b = 0; b < bins; b++) {
      const bottom = v.starts[b]!;
      const top = Math.min(rowCount, bottom + v.span);
      let sum = 0;
      for (let y = Math.floor(bottom); y < top; y++) {
        const wy = Math.min(y + 1, top) - Math.max(y, bottom);
        const imgRow = rowTop + rowCount - 1 - y;
        for (let x = Math.floor(left); x < right; x++) {
          const wx = Math.min(x + 1, right) - Math.max(x, left);
          const p = (imgRow * width + x) * 4;
          sum += luma(data[p]!, data[p + 1]!, data[p + 2]!) * data[p + 3]! * wx * wy;
        }
      }
      out[f * bins + b] = FROM_LUMA[channel(sum / area)]!;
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
  checkResampleWork(width, rowCount, frames, bins);
  const cos = new Uint8Array(frames * bins);
  const sin = new Uint8Array(frames * bins);
  const w = new Uint8Array(frames * bins);
  const h = samplingAxis(width, frames);
  const v = samplingAxis(rowCount, bins);
  const scale = Math.min(1, width / frames, rowCount / bins) / (h.span * v.span * 255);
  let confidence = 0;
  for (let f = 0; f < frames; f++) {
    const left = h.starts[f]!;
    const right = Math.min(width, left + h.span);
    for (let b = 0; b < bins; b++) {
      const bottom = v.starts[b]!;
      const top = Math.min(rowCount, bottom + v.span);
      let sc = 0;
      let ss = 0;
      for (let y = Math.floor(bottom); y < top; y++) {
        const wy = Math.min(y + 1, top) - Math.max(y, bottom);
        const imgRow = rowTop + rowCount - 1 - y;
        for (let x = Math.floor(left); x < right; x++) {
          const wx = Math.min(x + 1, right) - Math.max(x, left);
          const p = (imgRow * width + x) * 4;
          const alpha = data[p + 3]!;
          if (alpha === 0) continue;
          const r = data[p]! - 127.5;
          const g = data[p + 1]! - 127.5;
          const radius = Math.sqrt(r * r + g * g);
          const ring = Math.max(0, 1 - Math.abs(radius - 127.5) / 60);
          const chroma = Math.max(0, 1 - data[p + 2]! / 96);
          if (ring === 0 || chroma === 0) continue;
          const gain = wx * wy * ring * chroma * alpha / radius;
          sc += r * gain;
          ss += g * gain;
        }
      }
      const len = Math.sqrt(sc * sc + ss * ss);
      const i = f * bins + b;
      const trust = Math.min(1, len * scale);
      confidence += trust;
      w[i] = channel(trust * 255);
      const k = len > 1e-6 ? 127.5 / len : 0;
      cos[i] = channel(sc * k + 127.5);
      sin[i] = channel(ss * k + 127.5);
    }
  }
  return { cos, sin, w, reliability: confidence / Math.max(1, w.length) };
}

export interface Decoded {
  spec: Spectrum;
  mode: ReadMode;
  guessed: boolean;
}

const PHASE_TRUST = { intact: 0.975, anchor: 0.06 };

type PixelLuma = (x: number, y: number) => number;

function stubFromRows(
  width: number,
  height: number,
  at: PixelLuma,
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
    if (info && !info.inset) return info;
  }
  return null;
}

function matchesFooter(pixels: Pixels, width: number, height: number, meta: Meta): boolean {
  if (width < 28 || height < 2) return false;
  const pattern = stubFits(meta.frames) ? stubLuma(meta.frames, meta.sr, meta.win, meta.exact && !meta.precision) : null;
  if (!pattern) return false;
  const step = pattern.length / width;
  const start = (height - 1) * width * 4;
  let dark = 0;
  let light = 0;
  let darkMatches = 0;
  let lightMatches = 0;
  for (let x = 0; x < width; x++) {
    const from = cellLo(x, step, pattern.length);
    const to = cellHi(x, step, pattern.length, from) - 1;
    const expected = pattern[from]!;
    if (expected !== pattern[to]) continue;
    const at = start + x * 4;
    const r = pixels[at]!;
    const g = pixels[at + 1]!;
    const b = pixels[at + 2]!;
    const neutral = pixels[at + 3]! >= 128 && Math.max(r, g, b) - Math.min(r, g, b) <= 18;
    if (expected < 128) {
      dark++;
      if (neutral && g < 80) darkMatches++;
    } else {
      light++;
      if (neutral && g > 175) lightMatches++;
    }
  }
  return dark >= 6 && light >= 6 && darkMatches >= dark * 0.8 && lightMatches >= light * 0.8;
}

function hasSignature(width: number, height: number, start: number, divider: number, at: PixelLuma): boolean {
  if (start < 1 || start + 3 * divider >= height || width < 16) return false;
  let tests = 0;
  let matches = 0;
  const xStep = Math.max(1, Math.floor(width / 24));
  for (let x = 0; x < width; x += xStep) {
    const line = at(x, start);
    const dark = Math.max(at(x, start + 2 * divider), at(x, start + 3 * divider));
    tests++;
    if (dark <= 38 && line <= 150 && line - dark >= 18) matches++;
  }
  return matches >= tests * 0.88;
}

function partialSignatureRepeat(width: number, height: number, meta: Meta, at: PixelLuma): number {
  const layout = imageLayout(meta.frames);
  if (width !== layout.width || height >= meta.bins + layout.rows + stubRows()) return 0;
  return hasSignature(width, height, meta.bins, signatureDividerRows(width), at) ? layout.repeat : 0;
}

function hasTicketContrast(width: number, row: number, at: PixelLuma): boolean {
  const step = Math.max(1, Math.min(24, Math.floor(width / 96)));
  let low = false;
  let high = false;
  for (let x = 0; x < width; x += step) {
    const value = at(x, row);
    low ||= value <= 72;
    high ||= value >= 160;
    if (low && high) return true;
  }
  return false;
}

function nearbyDivider(width: number, height: number, guess: number, divider: number, at: PixelLuma): number | null {
  for (let offset = 0; offset <= Math.max(2, divider); offset++) {
    if (hasSignature(width, height, guess - offset, divider, at)) return guess - offset;
    if (offset && hasSignature(width, height, guess + offset, divider, at)) return guess + offset;
  }
  return null;
}

function protectedTicket(width: number, height: number, at: PixelLuma, meta: Meta | null):
  { info: StubInfo; start: number; scale: number } | null {
  if (width < 46) return null;
  const rows = stubRows();
  const maxDivider = 2 * signatureDividerRows(MAX_CANVAS_SIDE);
  const scan = 2 * (signatureRows(MAX_CANVAS_SIDE) + rows);
  let probes = 0;
  for (let y = Math.max(1, height - scan); y < height && probes < 12;) {
    if (!hasTicketContrast(width, y, at)) {
      y++;
      continue;
    }
    const top = y++;
    while (y < height && hasTicketContrast(width, y, at)) y++;
    const band = y - top;
    if (band > 2 * rows + 2) continue;
    let separated = false;
    for (let divider = 1; divider <= maxDivider && !separated; divider++) {
      separated = nearbyDivider(width, height, top - 4 * divider, divider, at) !== null;
    }
    if (!separated) continue;
    probes++;
    const center = top + Math.floor(band / 2);
    const profile = Uint8Array.from({ length: width }, (_, x) => at(x, center));
    const info = decodeStub(profile);
    if (!info?.inset || (meta && (info.width !== meta.frames || info.sr !== meta.sr || info.win !== meta.win))) continue;
    const raster = imageLayout(info.width).width;
    const sx = width / raster;
    const scale = Math.abs(band - rows) <= Math.abs(band - rows * sx) + 0.5 ? 1 : sx;
    const divider = Math.max(1, Math.round(signatureDividerRows(raster) * scale));
    const start = nearbyDivider(width, height, top - Math.round(signatureTicketOffset(raster) * scale), divider, at);
    if (start !== null) return { info, start, scale };
  }
  return null;
}

function metadataFromTicket(stub: StubInfo, bins: number, bits: number): Meta {
  const { sr, win } = stub;
  const exact = bits === 0;
  const hop = hopOfWin(win);
  const frames = fitImageFrames(stub.width, bins, hop, exact);
  return { sr, win, hop, frames, bins, samples: frames * hop, bits, ref: 0, exact };
}

function signatureBoundary(
  width: number,
  height: number,
  meta: Meta,
  rows: number,
  at: PixelLuma,
): number | null {
  const layout = imageLayout(meta.frames);
  const sx = width / layout.width;
  const sourceHeight = rows + layout.rows + (stubSupportsRate(meta.sr) ? stubRows() : 0);
  const sy = height / sourceHeight;
  const divider = signatureDividerRows(layout.width);
  const byWidth = Math.round(rows * sx);
  const byHeight = Math.max(1, Math.round(rows * sy));
  return nearbyDivider(width, height, byWidth, Math.max(1, Math.round(divider * sx)), at) ??
    nearbyDivider(width, height, byHeight, Math.max(1, Math.round(divider * sy)), at) ??
    (Math.abs(height - sourceHeight * sx) <= 2 && byWidth >= 1 && byWidth < height ? byWidth : null);
}

function imageRows(
  width: number,
  height: number,
  originalWidth: number,
  originalRows: number | null,
  footer: boolean,
): number {
  const ticket = stubRows();
  const scale = width / originalWidth;
  if (originalRows !== null) {
    if (height === originalRows || height === originalRows + ticket) return originalRows;
    const plainError = Math.abs(height - originalRows * scale);
    const footerError = Math.abs(height - (originalRows + ticket) * scale);
    if (footer || (footerError <= 1.5 && footerError < plainError)) {
      return Math.max(1, Math.round((height * originalRows) / (originalRows + ticket)));
    }
  }
  return footer ? Math.max(1, height - Math.max(1, Math.round(ticket * scale))) : height;
}

function fromIndexed(
  idx: NonNullable<Awaited<ReturnType<typeof readIndexedRamp>>>,
  meta: Meta | null,
  depth: number,
): Decoded | null {
  const { width, height } = idx;
  const at: PixelLuma = (x, y) => idx.levels[y * width + x]!;
  const repeat = meta ? nativeRepeat(width, height, meta.frames, meta.bins) || partialSignatureRepeat(width, height, meta, at) : 0;
  if (meta && !repeat) return null;
  const ticket = repeat ? null : protectedTicket(width, height, at, null);
  const stub = repeat ? null : ticket?.info ?? stubFromRows(width, height, at);
  const rows = ticket?.start ?? (stub ? Math.max(1, height - stubRows()) : height);
  const full = stub ? stub.win / 2 + 1 : 0;
  const inferred = ticket ? Math.min(full, Math.max(2, Math.round(rows / ticket.scale))) : full;
  const bits = ticket && (depth === 2 || depth === 4) ? depth : 8;
  const decoded = meta ?? (stub ? metadataFromTicket(stub, inferred, bits) :
    metaFromGeometry(width, rows, false, 8));
  const { frames, bins } = decoded;
  const bandRows = repeat ? bins : rows;
  checkResampleWork(width, bandRows, frames, bins);
  const levels = new Uint8Array(frames * bins);
  const sx = width / frames;
  const sy = bandRows / bins;
  if (repeat || (frames === width && bins === bandRows)) {
    const step = repeat || 1;
    for (let y = 0; y < bins; y++) {
      const start = y * width;
      let i = bins - 1 - y;
      for (let x = 0; x < width; x += step, i += bins) levels[i] = idx.levels[start + x]!;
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
    guessed: !meta && (!stub || !!ticket),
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

async function fromPrecision(info: PngInfo, meta: Meta | null): Promise<Decoded | null> {
  const { width, height, phaseCrc } = info;
  const inferred = meta === null;
  const native = meta ? nativeRepeat(width, height, meta.frames, meta.bins) : 0;
  if (meta ? !native && width !== imageLayout(meta.frames).width : !phaseCrc) return null;
  const pixels = await readRgb16(info);
  if (!pixels) return null;
  const at: PixelLuma = (x, y) => pixels[(y * width + x) * 6 + 2]!;
  if (!meta) {
    const ticket = protectedTicket(width, height, at, null);
    if (!ticket || ticket.scale !== 1 || imageLayout(ticket.info.width).width !== width ||
      ticket.start < 2 || ticket.start > ticket.info.win / 2 + 1) return null;
    meta = sanitize({ ...metadataFromTicket(ticket.info, ticket.start, 0), precision: true });
    if (!meta || meta.frames !== ticket.info.width) return null;
  }
  const { frames, bins } = meta;
  const repeat = inferred ? imageLayout(frames).repeat : native || partialSignatureRepeat(width, height, meta, at);
  if (!repeat) return null;

  const stride = frames * 6;
  if (repeat > 1) {
    const expandedStride = info.width * 6;
    for (let y = 0; y < bins; y++) {
      for (let x = 0, source = y * expandedStride, dest = y * stride; x < frames; x++, source += 6 * repeat, dest += 6) {
        for (let byte = 0; byte < 6; byte++) pixels[dest + byte] = pixels[source + byte]!;
      }
    }
  }
  if (phaseCrc !== null) {
    const seal = phaseSeal(frames, bins);
    for (let y = 0; y < bins; y++) seal.feed(y, pixels, y * stride);
    const matches = seal.match(phaseCrc);
    if (matches.includes(0)) return inferred ? null : damagedPrecision(meta, pixels, { tile: seal.tile, matches });
  }

  const levels = new Uint8Array(frames * bins);
  const low = new Uint8Array(levels.length);
  const angle = new Uint16Array(levels.length);
  let repeatedBytes = phaseCrc === null;
  let nonzero = false;
  for (let top = 0; top < bins; top += TRANSPOSE_ROWS) {
    const bottom = Math.min(bins, top + TRANSPOSE_ROWS);
    for (let frame = 0; frame < frames; frame++) {
      let at = top * stride + frame * 6;
      let i = frame * bins + bins - 1 - top;
      for (let y = top; y < bottom; y++, at += stride, i--) {
        const g = pixels[at + 2]!;
        if (!onRamp(pixels[at]!, g, pixels[at + 4]!)) return inferred ? null : damagedPrecision(meta, pixels);
        if (repeatedBytes) {
          repeatedBytes = pixels[at] === pixels[at + 1] && g === pixels[at + 3] &&
            pixels[at + 4] === pixels[at + 5];
          nonzero ||= g > 0;
        }
        levels[i] = g;
        low[i] = pixels[at + 3]!;
        angle[i] = (pixels[at + 1]! << 8) | pixels[at + 5]!;
      }
    }
  }
  if (repeatedBytes && nonzero) return damagedPrecision(meta, pixels);
  return {
    spec: { meta, levels, phaseCos: null, phaseSin: null, precision: { low, angle } },
    mode: inferred ? "degraded" : "exact",
    guessed: inferred,
  };
}

function damagedPrecision(
  meta: Meta,
  pixels: Uint8Array,
  checked?: { tile: (x: number, y: number) => number; matches: Uint8Array },
): Decoded {
  const { frames, bins } = meta;
  const levels = new Uint8Array(frames * bins);
  const precision = checked?.matches.includes(1) ? {
    low: new Uint8Array(levels.length),
    angle: new Uint16Array(levels.length),
    valid: new Uint8Array(Math.ceil(levels.length / 8)),
  } : undefined;
  for (let y = 0; y < bins; y++) {
    let p = y * frames * 6;
    let i = bins - 1 - y;
    for (let x = 0; x < frames; x++, i += bins, p += 6) {
      const g = pixels[p + 2]!;
      if (precision && checked?.matches[checked.tile(x, y)] === 1 && onRamp(pixels[p]!, g, pixels[p + 4]!)) {
        levels[i] = g;
        precision.low[i] = pixels[p + 3]!;
        precision.angle[i] = (pixels[p + 1]! << 8) | pixels[p + 5]!;
        precision.valid[i >>> 3] = precision.valid[i >>> 3]! | (1 << (i & 7));
      } else {
        levels[i] = pixelLevel(pixels[p]!, g, pixels[p + 4]!);
      }
    }
  }
  return {
    spec: {
      meta, levels, phaseCos: null, phaseSin: null,
      ...(precision?.valid.some(Boolean) ? { precision, phaseWeak: true } : {}),
    },
    mode: "degraded",
    guessed: false,
  };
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
  const named = filenameParameters(fileName);
  let meta = named?.meta ?? null;
  let recordedBins = named?.recordedBins ?? false;
  let signed = named?.signed ?? false;
  let rgba: Awaited<ReturnType<typeof bitmapPixels>> | null = null;
  if (container === "png") {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const png = inspectPng(bytes);
    if (!png) throw new Error(t("errImageDecode"));
    const recorded = textToMeta(png.meta ?? "");
    meta = recorded ?? meta;
    recordedBins ||= !!recorded;
    signed ||= png.id !== null;
    if (meta?.precision || (!meta && png.phaseCrc)) {
      const decoded = await fromPrecision(png, meta);
      if (decoded) return decoded;
    }
    if (meta?.exact && !meta.precision) {
      const pixels = await readRgbaPng(png);
      if (pixels) rgba = { ...dims, pixels };
    } else if (!meta || (!meta.precision &&
      (png.width === meta.frames || png.width === imageLayout(meta.frames).width))) {
      const indexed = await readIndexedRamp(png);
      if (indexed) {
        const decoded = fromIndexed(indexed, meta, png.bitDepth);
        if (decoded) {
          if (png.cues && meta && png.meta) {
            const { spec } = decoded;
            const cues = await readCues(png.cues, spec.levels, metaToText(meta), meta.frames, meta.bins);
            if (cues) spec.phaseCues = cues;
          }
          return decoded;
        }
      }
    }
  }
  const { pixels, width: w, height } = rgba ?? await bitmapPixels(file);
  const panels = meta?.exact && !meta.precision ? BANDS : 1;
  const originalRows = recordedBins && meta ? meta.bins * panels : null;
  const at: PixelLuma = (x, y) => visibleLuma(pixels, (y * w + x) * 4);
  const nativeSize = originalRows !== null && meta !== null && !!(nativeRepeat(w, height, meta.frames, originalRows) ||
    (panels === 1 && partialSignatureRepeat(w, height, meta, at)));
  const ticket = nativeSize ? null : protectedTicket(w, height, at, meta);
  const legacy = !nativeSize && !ticket && !signed ? stubFromRows(w, height, at) : null;
  const stub = ticket?.info ?? legacy;
  const footer = legacy
    ? meta === null || legacy.width === meta.frames
    : meta !== null && !nativeSize && !signed && !ticket && matchesFooter(pixels, w, height, meta);
  const frames = meta?.frames ?? stub?.width ?? w;
  const branded = ticket?.start ?? (!nativeSize && signed && meta && originalRows !== null
    ? signatureBoundary(w, height, meta, originalRows, at)
    : null);
  const h = nativeSize ? originalRows! : branded ??
    (meta || stub ? imageRows(w, height, frames, originalRows, footer) : height);
  const rowScale = ticket?.scale ?? w / (branded !== null ? imageLayout(frames).width : frames);

  if (meta && !recordedBins && !meta.exact) {
    const inferred = Math.max(2, Math.round(h / rowScale));
    if (inferred < meta.bins - 2) meta = { ...meta, bins: inferred };
  }

  const inferredSettings = !meta && !!ticket;
  if (!meta && stub && (!stub.exact || h >= BANDS)) {
    const full = stub.win / 2 + 1;
    const bins = stub.exact ? full : Math.max(2, Math.min(full, Math.round(h / rowScale)));
    meta = metadataFromTicket(stub, bins, stub.exact ? 0 : 8);
  }

  const guessed = meta === null && recognizeExact(pixels, w, h);
  if (guessed) meta = metaFromGeometry(w, Math.floor(h / BANDS), true, 0);

  if (meta?.exact && !meta.precision && h >= BANDS) {
    const bandRows = Math.floor(h / BANDS);
    const { frames, bins } = meta;
    const levels = sampleLevels(pixels, w, 0, bandRows, frames, bins);
    const ph = samplePhase(pixels, w, h - bandRows, bandRows, frames, bins);
    const strong = container === "png" && w === frames && h === BANDS * bins &&
      ph.reliability >= PHASE_TRUST.intact;
    const keep = strong || ph.reliability >= PHASE_TRUST.anchor;
    return {
      spec: {
        meta,
        levels,
        phaseCos: keep ? ph.cos : null,
        phaseSin: keep ? ph.sin : null,
        phaseW: keep ? ph.w : null,
        phaseWeak: keep && !strong,
      },
      mode: strong ? "exact" : "degraded",
      guessed,
    };
  }

  const next = meta ?? paramsForImage(Math.min(w, FOREIGN_FRAMES), Math.max(2, Math.min(h, 1025)), DEFAULT_SR, 8, 0, false);
  const levels = sampleLevels(pixels, w, 0, h, next.frames, next.bins);
  const mode: ReadMode = meta === null ? "foreign" : !meta.exact && nativeSize ? "compact" : "degraded";
  return {
    spec: { meta: next, levels, phaseCos: null, phaseSin: null },
    mode,
    guessed: inferredSettings,
  };
}

function repeatColumns(row: Uint8Array, frames: number, repeat: number, channels: number): void {
  if (repeat === 1) return;
  for (let f = frames - 1; f >= 0; f--) {
    const from = f * channels;
    const to = from * repeat;
    if (channels === 1) {
      row.fill(row[from]!, to, to + repeat);
    } else {
      for (let x = 0; x < repeat; x++) row.copyWithin(to + x * channels, from, from + channels);
    }
  }
}

const SIGNATURE_RGB16 = [
  [5, 13, 10], [43, 76, 61], [161, 190, 177], [239, 249, 243],
].map(color => Uint8Array.from(color.flatMap(channel => [channel, channel])));

function imageFooter(meta: Meta, id: string) {
  const layout = imageLayout(meta.frames);
  const signature = makeExportSignature(layout.width, id);
  const offset = signatureTicketOffset(layout.width);
  const strip = stubInsetLuma(layout.width, meta.frames, meta.sr, meta.win);
  const bandRows = strip ? stubRows() : 0;
  const roles = strip && Uint8Array.from(strip, value => value > 125 ? SIGNATURE_INK.text : SIGNATURE_INK.background);
  return {
    ...layout,
    rows: layout.rows + bandRows,
    row(y: number, destination: Uint8Array): void {
      if (roles && y >= offset && y < offset + bandRows) {
        destination.set(roles);
      } else {
        signature.row(y >= offset + bandRows ? y - bandRows : y, destination);
      }
    },
  };
}

function precisionPng(
  spec: Spectrum,
  precision: NonNullable<Spectrum["precision"]>,
  metadata: string,
  id: string,
): Promise<Blob> {
  const { frames, bins } = spec.meta;
  const footer = imageFooter(spec.meta, id);
  const { width, repeat, rows } = footer;
  const colors = new Uint8Array(width);
  const seal = phaseSeal(frames, bins);
  return rgb16Png(width, bins + rows, metadata, (y, row) => {
    if (y < bins) {
      const bin = bins - 1 - y;
      for (let frame = 0; frame < frames; frame++) {
        const p = frame * 6;
        const i = frame * bins + bin;
        const g = spec.levels[i]!;
        const a = precision.angle[i]!;
        row[p] = RAMP[g * 3]!;
        row[p + 1] = a >>> 8;
        row[p + 2] = g;
        row[p + 3] = precision.low[i]!;
        row[p + 4] = RAMP[g * 3 + 2]!;
        row[p + 5] = a;
      }
      seal.feed(y, row, 0);
      repeatColumns(row, frames, repeat, 6);
    } else {
      footer.row(y - bins, colors);
      for (let x = 0; x < width; x++) row.set(SIGNATURE_RGB16[colors[x]!]!, x * 6);
    }
  }, seal.text, id);
}

async function compactPng(spec: Spectrum, metadata: string, id: string): Promise<Blob> {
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
  const footer = imageFooter(meta, id);
  const { width, repeat, rows } = footer;
  const colors = [0, Math.max(1, Math.round(steps * 0.22)), Math.round(steps * 0.72), steps];
  const cues = spec.phaseCues ? await writeCues(spec.phaseCues, levels, metadata) : undefined;
  const bytes = await indexedPng(
    (y, row) => {
      if (y < bins) {
        const b = bins - 1 - y;
        for (let f = 0; f < frames; f++) row[f] = Math.round((levels[f * bins + b]! * steps) / 255);
        repeatColumns(row, frames, repeat, 1);
      } else {
        footer.row(y - bins, row);
        for (let x = 0; x < width; x++) row[x] = colors[row[x]!]!;
      }
    },
    width,
    bins + rows,
    depth,
    palette,
    metadata,
    cues,
    id,
  );
  return new Blob([bytes], { type: "image/png" });
}

export async function spectrumToPng(spec: Spectrum): Promise<Blob> {
  await kernelReady();
  if (spec.meta.exact && (!spec.precision || spec.precision.valid))
    throw new Error("The spectrum has no 16-bit phase data");
  const metadata = metaToText(spec.meta);
  const id = await exportId(spec, metadata);
  return spec.precision ? precisionPng(spec, spec.precision, metadata, id) : compactPng(spec, metadata, id);
}
