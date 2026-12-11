import type { Bytes, Samples } from "./arrays";
import { captureCues, CUE_FRAME_BYTES, filterCues, projectCues } from "./compact-cues.ts";
import { t } from "./i18n.ts";
import { SR_MIN, SR_MAX, clampEncode, dbSpanOf, hopOf, sourceSr, srLabel, stepsOf, winOf, type Encode } from "./params.ts";
import { angleCode, magnitudeCode, magnitudeDb, precisionDecoder, type Precision } from "./precision.ts";
import { repairPrecision } from "./precision-repair.ts";
import { repairMagnitude, TUNE, type PhaseAnchor } from "./phase.ts";
import { resampledLength, sampleRange } from "./resample.ts";
import { rtisiLa, type Band } from "./rtisi.ts";
import { Frames, overlapGain, padOf, uncovered } from "./stft.ts";
import { yieldTask } from "./yield-task.ts";

export const BANDS = 2;

const MIN_WIN = 256;
const MAX_WIN = 4096;

export const MAX_PIXELS = 16_000_000;
export const MAX_SAMPLES = MAX_PIXELS / 2;

export const MAX_FRAMES = 65535;

export const DEFAULT_SR = 44100;

export const maxFramesFor = (bins: number, bands = 1): number =>
  Math.min(MAX_FRAMES, Math.floor(MAX_PIXELS / (bins * bands)));

export const fitImageFrames = (frames: number, bins: number, hop: number, exact: boolean): number =>
  Math.max(1, Math.min(frames, maxFramesFor(bins, exact ? BANDS : 1), Math.floor(MAX_SAMPLES / hop)));

const DB_MIN = -120;
const DB_MAX = 0;
const DB_SPAN = DB_MAX - DB_MIN;
const DB_TO_LIN = Math.LN10 / 20;

const SLICE_MS = 12;
const COMPACT_DB_MIN = -224;
const COMPACT_POWER_FLOOR = 10 ** (COMPACT_DB_MIN / 10);
const COMPACT_DB_STEP = 232 / 65535;
const CUE_PEAK_RANGE = Math.round(16 / COMPACT_DB_STEP);

export class Aborted extends Error {
  constructor() {
    super("aborted");
    this.name = "Aborted";
  }
}

export interface Meta {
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
}

export interface Spectrum {
  levels: Uint8Array;

  phaseCos: Uint8Array | null;
  phaseSin: Uint8Array | null;

  phaseW?: Uint8Array | null;
  phaseWeak?: boolean;
  phaseCues?: Bytes;
  precision?: Precision;

  meta: Meta;
}

// Exact, with phase data complete and trustworthy: synthesis reads the phase directly and nothing
// needs rebuilding (the "Rebuild phase" button is shown under the same condition).
export const hasStrongPhase = (s: Spectrum): boolean =>
  !!(s.meta.exact && ((s.precision && !s.precision.valid) || (s.phaseCos && s.phaseSin && !s.phaseWeak)));

interface Shape {
  win: number;
  hop: number;
  frames: number;
  bins: number;
  samples: number;
}

const pow2 = (n: number): number => {
  let v = MIN_WIN;
  while (v < n && v < MAX_WIN) v *= 2;
  return v;
};

export function rowsFor(win: number, sr: number, fmax: number): number {
  const full = win / 2 + 1;
  if (fmax <= 0) return full;
  const perBin = sr / win;
  return Math.max(8, Math.min(full, Math.floor(fmax / perBin) + 1));
}

export const cutoffOf = (enc: Encode): number => (enc.mode === "compact" ? enc.fmax : 0);

interface Plan {
  win: number;
  hop: number;
  bins: number;
  bands: number;
}

const planOf = (enc: Encode, sr: number): Plan => {
  const win = winOf(enc);
  return {
    win,
    hop: hopOf(enc),
    bins: rowsFor(win, sr, cutoffOf(enc)),
    bands: enc.mode === "exact" ? BANDS : 1,
  };
};

export function shapeFor(enc: Encode, sr: number, samples: number): Shape {
  const { win, hop, bins, bands } = planOf(enc, sr);
  const frames = Math.floor(Math.max(1, samples) / hop) + 1;

  if (samples > MAX_SAMPLES || frames > maxFramesFor(bins, bands))
    throw new Error(t("errTooLong"));

  return { win, hop, frames, bins, samples };
}

function fits(enc: Encode, sr: number, samples: number): boolean {
  const { hop, bins, bands } = planOf(enc, sr);
  return samples <= MAX_SAMPLES && Math.floor(Math.max(1, samples) / hop) + 1 <= maxFramesFor(bins, bands);
}

function ceilingOf(enc: Encode, sr: number): number {
  const { hop, bins, bands } = planOf(enc, sr);
  return Math.floor(Math.min(MAX_SAMPLES, (maxFramesFor(bins, bands) - 1) * hop) / sr);
}

function withRate(e: Encode, sr: number, src: number): Encode {
  return { ...e, sr: sr === src ? 0 : sr, fmax: e.fmax > 0 && e.fmax >= sr / 2 ? 0 : e.fmax };
}

function highestFit(
  e: Encode,
  src: number,
  srcSamples: number,
  lo: number,
  hi: number,
): number | null {
  for (let rate = hi; rate >= lo;) {
    const { hop, bins, bands } = planOf(e, rate);
    const limit = Math.min(MAX_SAMPLES, maxFramesFor(bins, bands) * hop - 1);
    if (resampledLength(srcSamples, src, rate) <= limit) return rate;
    rate = Math.min(rate - 1, Math.ceil((limit + 0.5) * src / srcSamples) - 1);
  }
  return null;
}

export function fitEncode(
  e: Encode,
  srcSr: number,
  srcSamples: number,
): { enc: Encode; note: string | null } {
  const src = sourceSr(srcSr);
  const asked = e.sr > 0 && Number.isFinite(e.sr) ? Math.round(e.sr) : src;
  const want = Math.min(src, SR_MAX, asked);
  const at = (sr: number): number => resampledLength(Math.max(0, srcSamples), src, sr);
  if (fits(e, want, at(want)))
    return want === asked ? { enc: e, note: null } : { enc: withRate(e, want, src), note: null };

  const floor = Math.min(want, Math.max(SR_MIN, Math.ceil(src / 2)));
  const secs = Math.max(0, Math.round(srcSamples / src));
  const sr = highestFit(e, src, srcSamples, floor, Math.max(floor, want - 1));
  if (sr !== null)
    return {
      enc: withRate(e, sr, src),
      note: t("hintFit", {
        secs: String(secs),
        want: srLabel(want),
        ceiling: String(ceilingOf(e, want)),
        sr: srLabel(sr),
      }),
    };

  const last = withRate(e, floor, src);
  const cap = Math.max(1, ceilingOf(last, floor));
  const keep = Math.min(cap, e.end > e.start ? e.end - e.start : cap);
  return {
    enc: { ...last, end: e.start + keep },
    note: t("hintTrim", { keep: String(keep) }),
  };
}

export function planEncode(requested: Encode, rate: number, samples: number) {
  const [start, end] = sampleRange(samples, rate, requested.start, requested.end);
  if (end <= start) throw new Error(t("errRange"));
  const nativeRate = sourceSr(rate);
  const settings = fitEncode(clampEncode(requested, nativeRate), nativeRate, resampledLength(end - start, rate, nativeRate));
  return { ...settings, to: settings.enc.sr || nativeRate };
}

const levelToMagDb = (level: number): number => DB_MIN + (level / 255) * DB_SPAN;

const referenceDb = (ref: number): number => Math.min(240, Math.max(-900, ref));

function levelToDb(level: number, meta: Meta): number {
  if (meta.precision) return referenceDb(meta.ref) + magnitudeDb(Math.max(1, (level << 8) + 128));
  if (meta.exact) return levelToMagDb(level);
  const bits = Math.max(1, meta.bits);
  const steps = stepsOf(bits);
  const q = Math.round((level * steps) / 255);
  return referenceDb(meta.ref) - dbSpanOf(bits) + (q / steps) * dbSpanOf(bits);
}

function peakOf(pcm: Samples): number {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]!));
  return peak;
}

export async function encode(
  pcm: Samples,
  sr: number,
  enc: Encode,
  alive?: () => boolean,
  onProgress?: (p: number) => void,
): Promise<Spectrum> {
  const { win, hop, frames, bins, samples } = shapeFor(enc, sr, pcm.length);
  const exact = enc.mode === "exact";
  const inputPeak = peakOf(pcm);
  const ref = inputPeak > 0 ? referenceDb(Math.round(200 * Math.log10(inputPeak)) / 10) : 0;
  const scale = (win / 4) * Math.exp(ref * DB_TO_LIN);
  const scale2 = scale * scale;
  const cellCount = frames * bins;
  const levels = new Uint8Array(cellCount);
  const precision = exact ? { low: new Uint8Array(cellCount), angle: new Uint16Array(cellCount) } : undefined;
  const bits = exact ? 0 : Math.max(1, enc.bits);
  const meta: Meta = { sr, win, hop, frames, bins, samples, bits, ref, exact, ...(exact ? { precision: true } : {}) };
  const spec: Spectrum = { meta, levels, phaseCos: null, phaseSin: null, ...(precision ? { precision } : {}) };

  if (alive && !alive()) throw new Aborted();
  if (inputPeak === 0) {
    onProgress?.(1);
    return spec;
  }

  const mags = exact ? null : new Uint16Array(cellCount);
  const cues = exact ? null : new Uint8Array(frames * CUE_FRAME_BYTES);
  const core = new Frames(win);
  try {
    let peak = 0;
    let next = Date.now() + SLICE_MS;
    let { re, im } = core.data();
    for (let f = 0; f < frames; f++) {
      core.analyse(pcm, f * hop - win / 2);
      const base = f * bins;
      if (precision) {
        for (let b = 0; b < bins; b++) {
          const r = re[b]!;
          const c = im[b]!;
          const code = magnitudeCode((r * r + c * c) / scale2);
          if (!code) continue;
          const i = base + b;
          levels[i] = code >>> 8;
          precision.low[i] = code;
          precision.angle[i] = angleCode(r, c);
        }
      } else if (mags && cues) {
        let totalPower = 0;
        for (let b = 0; b < bins; b++) {
          const r = re[b]!;
          const c = im[b]!;
          const p = r * r + c * c;
          totalPower += p;
          const power = p / scale2;
          if (power > peak) peak = power;
          if (!(power >= COMPACT_POWER_FLOOR)) continue;
          const db = 10 * Math.log10(power);
          mags[base + b] = Math.min(65535, Math.round((db - COMPACT_DB_MIN) / COMPACT_DB_STEP));
        }
        captureCues(cues, f, re, im, mags, bins, CUE_PEAK_RANGE, totalPower);
      }
      if ((f & 15) === 15 && Date.now() >= next) {
        if (alive && !alive()) throw new Aborted();
        onProgress?.((f + 1) / frames);
        if (alive) await yieldTask();
        if (alive || onProgress) ({ re, im } = core.data());
        next = Date.now() + SLICE_MS;
      }
    }

    if (mags) {
      meta.ref = Number.isFinite(peak) && peak > 0
        ? Math.round((10 * Math.log10(peak) + ref + 1) * 10) / 10 : 0;
      const steps = stepsOf(bits);
      const span = dbSpanOf(bits);
      const gain = COMPACT_DB_STEP * steps / span;
      const bias = (COMPACT_DB_MIN - (meta.ref - span - ref)) * steps / span;
      for (let i = 0; i < cellCount; i++) {
        const q = Math.round(mags[i]! * gain + bias);
        levels[i] = Math.round(Math.max(0, Math.min(steps, q)) * 255 / steps);
      }
      if (cues && filterCues(cues, levels, bins)) spec.phaseCues = cues;
    }
    if (alive && !alive()) throw new Aborted();
    onProgress?.(1);
    return spec;
  } finally {
    core.close();
  }
}

async function synthesisePrecise(
  { meta, levels }: Spectrum,
  { low, angle }: Precision,
  alive?: () => boolean,
  onProgress?: (p: number) => void,
): Promise<Samples> {
  const { win, hop, frames, bins, samples } = meta;
  const output = new Float32Array(samples);
  if (alive && !alive()) throw new Aborted();
  if (!levels.some(Boolean) && !low.some(Boolean)) {
    onProgress?.(1);
    return output;
  }
  const { magnitude, cos, sin } = precisionDecoder();
  const scale = (win / 4) * Math.exp(referenceDb(meta.ref) * DB_TO_LIN);
  const core = new Frames(win);
  try {
    let { re, im } = core.data();
    let next = Date.now() + SLICE_MS;
    for (let f = 0; f < frames; f++) {
      const base = f * bins;
      for (let b = 0; b < bins; b++) {
        const i = base + b;
        const m = magnitude[(levels[i]! << 8) | low[i]!]! * scale;
        const a = angle[i]!;
        re[b] = m * cos[a]!;
        im[b] = m * sin[a]!;
      }
      core.add(output, f * hop - win / 2, bins);
      if ((f & 15) === 15 && Date.now() >= next) {
        if (alive && !alive()) throw new Aborted();
        onProgress?.((f + 1) / frames);
        if (alive) await yieldTask();
        if (alive || onProgress) ({ re, im } = core.data());
        next = Date.now() + SLICE_MS;
      }
    }
    if (alive && !alive()) throw new Aborted();
    onProgress?.(1);
    const gain = overlapGain(win, hop, frames, samples + win / 2, 1e-12);
    const half = win / 2;
    const first = hop * 4 === win ? Math.min(samples, win - hop - half) : samples;
    const last = Math.min(samples, Math.max(first, frames * hop - half));
    for (let i = 0; i < first; i++) output[i] = output[i]! * gain(i + half);
    for (let i = first; i < last; i++) output[i] = output[i]! * (2 / 3);
    for (let i = last; i < samples; i++) output[i] = output[i]! * gain(i + half);
    return output;
  } finally {
    core.close();
  }
}

async function synthesiseExact(
  spec: Spectrum,
  alive?: () => boolean,
  onProgress?: (p: number) => void,
): Promise<Samples> {
  const { meta, levels, phaseCos, phaseSin, precision } = spec;
  if (precision) return synthesisePrecise(spec, precision, alive, onProgress);
  if (!phaseCos || !phaseSin) return invert(spec, alive, onProgress);
  const { win, hop, bins, frames, samples } = meta;
  const core = new Frames(win);
  try {
    const padded = samples + win;
    const acc = new Float64Array(padded);
    const scale = win / 4;
    const magnitude = Float64Array.from({ length: 256 }, (_, i) =>
      i === 0 ? 0 : Math.exp(levelToMagDb(i) * DB_TO_LIN) * scale,
    );

    let next = 0;
    const holdC = new Float64Array(bins).fill(1);
    const holdS = new Float64Array(bins);
    let { re, im } = core.data();
    for (let f = 0; f < frames; f++) {
      const base = f * bins;
      for (let b = 0; b < bins; b++) {
        const m = magnitude[levels[base + b]!]!;
        const cr = (phaseCos[base + b]! - 127.5) / 127.5;
        const cs = (phaseSin[base + b]! - 127.5) / 127.5;
        const h = Math.sqrt(cr * cr + cs * cs);
        let c: number;
        let s: number;
        if (h > TUNE.deadZone) {
          c = cr / h;
          s = cs / h;
          holdC[b] = c;
          holdS[b] = s;
        } else {
          c = holdC[b]!;
          s = holdS[b]!;
        }
        re[b] = m * c;
        im[b] = m * s;
      }
      core.add(acc, f * hop, bins);
      if (Date.now() >= next) {
        if (alive && !alive()) throw new Aborted();
        onProgress?.((f + 1) / frames);
        await yieldTask();
        ({ re, im } = core.data());
        next = Date.now() + SLICE_MS;
      }
    }

    return uncovered(acc, overlapGain(win, hop, frames, padded), win / 2, samples);
  } finally {
    core.close();
  }
}

function bandOf(spec: Spectrum, scale: number): Band | null {
  const { meta, levels } = spec;
  const span = dbSpanOf(meta.bits);
  if (meta.exact || span >= 80) return null;
  if (levels.length < meta.frames * meta.bins) return null;
  const steps = stepsOf(meta.bits);
  const floorDb = referenceDb(meta.ref) - span;
  const lo = new Float64Array(256);
  const hi = new Float64Array(256);
  for (let lv = 0; lv < 256; lv++) {
    const q = Math.round((lv * steps) / 255);
    const c = Math.exp((floorDb + (q / steps) * span) * DB_TO_LIN) * scale;
    lo[lv] = q <= 0 ? 0 : c;
    hi[lv] = q >= steps ? 2 * c : q === 0 && meta.bits === 2 ? c * 0.1 : c;
  }
  return { levels, lo, hi };
}

const fitBand = (band: Band, d: number, i: number): number => {
  const lv = band.levels[i]!;
  const lo = band.lo[lv]!;
  if (d < lo) return lo;
  const hi = band.hi[lv]!;
  return d > hi ? hi : d;
};

function finish(x: Float64Array, start: number, samples: number, taper: number): Samples {
  const source = x.subarray(start, start + samples);
  let peak = 0;
  for (const v of source) peak = Math.max(peak, Math.abs(v));
  const out = new Float32Array(samples);
  if (!Number.isFinite(peak)) return out;
  if (peak > 0.99) {
    const gain = 0.99 / peak;
    for (let i = 0; i < samples; i++) out[i] = source[i]! * gain;
  } else {
    out.set(source);
  }
  const fade = Math.min(Math.floor(samples / 16), taper);
  if (fade >= 2) {
    for (let i = 0; i < fade; i++) {
      const taper = Math.sin((Math.PI / 2) * (i / fade));
      const tail = samples - 1 - i;
      out[i] = out[i]! * taper;
      out[tail] = out[tail]! * taper;
    }
  }
  return out;
}

async function glRefine(
  x: Float64Array,
  offset: number,
  magnitude: Float64Array,
  spec: Spectrum,
  iters: number,
  alive?: () => boolean,
  onProgress?: (p: number) => void,
  anchor?: PhaseAnchor | null,
  band?: Band | null,
): Promise<void> {
  const { meta, levels, phaseCues } = spec;
  const { win, hop, bins, frames, samples } = meta;
  const core = new Frames(win);
  try {
    const padded = samples + win;
    const acc = new Float64Array(x.length);
    const previous = iters > 1 ? new Float32Array(x.length) : null;

    const gain = overlapGain(win, hop, frames, padded);

    let next = 0;
    let { re, im } = core.data();

    for (let it = 0; it < iters; it++) {
      const history = it > 0 && (!phaseCues || it + 1 < iters) ? previous : null;
      let writtenUntil = 0;
      for (let f = 0; f < frames; f++) {
        const base = f * bins;
        const start = f * hop - offset;
        if (start >= x.length) break;
        core.analyse(x, start);
        for (let b = 0; b < bins; b++) {
          const cr = re[b]!;
          const ci = im[b]!;
          const d = Math.sqrt(cr * cr + ci * ci);
          const i = base + b;
          const m = band ? fitBand(band, d, i) : magnitude[levels[i]!]!;
          const scale = d > 0 ? m / d : 0;
          let pr = cr * scale;
          let pi = ci * scale;
          if (!d && levels[i] && m > 0) pr = (b & 1) ? -m : m;

          if (anchor) {
            const wv = anchor.w[i]! * (TUNE.anchorLambda / 255);
            if (wv > 0.01) {
              const ar = anchor.cos[i]! - 127.5;
              const ai = anchor.sin[i]! - 127.5;
              const ah = Math.sqrt(ar * ar + ai * ai);
              if (ah > 127.5 * TUNE.deadZone) {
                pr += wv * ((ar / ah) * m - pr);
                pi += wv * ((ai / ah) * m - pi);
              }
            }
          }

          re[b] = pr;
          im[b] = pi;
        }
        if (phaseCues) projectCues(phaseCues, f, bins, levels, magnitude, re, im);
        core.add(acc, start, bins, writtenUntil);
        writtenUntil = start + win;
        if (alive && (f & 31) === 31 && Date.now() >= next) {
          onProgress?.((it + (f + 1) / (frames + 1)) / iters);
          await yieldTask();
          if (!alive()) throw new Aborted();
          ({ re, im } = core.data());
          next = Date.now() + SLICE_MS;
        }
      }
      for (let i = 0; i < x.length; i++) {
        const y = acc[i]! * gain(i + offset);
        x[i] = history ? y + TUNE.momentum * (y - history[i]!) : y;
        if (previous) previous[i] = y;
      }

      onProgress?.((it + 1) / iters);
      if (alive && !alive()) throw new Aborted();
      if (Date.now() >= next) {
        await yieldTask();
        if (alive && !alive()) throw new Aborted();
        next = Date.now() + SLICE_MS;
      }
      ({ re, im } = core.data());
    }
  } finally {
    core.close();
  }
}

function restoreMagnitude(
  spec: Spectrum,
  magnitude: Float64Array,
  band: Band | null,
  anchor: PhaseAnchor | null,
  fine: boolean,
  alive?: () => boolean,
  onProgress?: (p: number) => void,
): Promise<Float64Array> {
  const { meta, levels } = spec;
  const { frames, bins, win, hop, samples } = meta;
  let next = 0;
  const end = fine ? 0.55 : 1;
  return rtisiLa({ levels, lut: magnitude }, frames, bins, win, hop, samples, {
    iters: fine ? TUNE.fine.rtisiIters : TUNE.rtisiIters,
    budget: fine ? TUNE.fine.rtisiBudget : TUNE.rtisiBudget,
    seed: { anchor, cues: spec.phaseCues },
    band,
    tick: (m, total) => {
      if (Date.now() < next) return;
      if (alive && !alive()) throw new Aborted();
      onProgress?.((m / total) * end);
      return (async () => {
        await yieldTask();
        next = Date.now() + SLICE_MS;
      })();
    },
  });
}

async function invert(
  input: Spectrum,
  alive?: () => boolean,
  onProgress?: (p: number) => void,
  fine = false,
): Promise<Samples> {
  const { meta, phaseCos, phaseSin, phaseW } = input;
  const { win, sr, frames, samples, bins, hop, bits } = meta;
  const fullBand = bins === win / 2 + 1;
  if (alive && !alive()) throw new Aborted();
  if (!samples || !input.levels.some(Boolean)) {
    onProgress?.(1);
    return new Float32Array(samples);
  }
  const levels = !meta.exact && fullBand && bits === 8 && 4 * hop === win && !phaseW && !input.phaseCues
    ? repairMagnitude(input.levels, frames, bins) : input.levels;
  const spec = levels === input.levels ? input : { ...input, levels };
  const taper = Math.floor(sr * (fullBand ? 0.0005 : 0.005));
  const scale = win / 4;
  const magnitude = Float64Array.from({ length: 256 }, (_, i) =>
    Math.exp(levelToDb(i, meta) * DB_TO_LIN) * scale,
  );
  const band = bandOf(spec, scale);
  const anchor = phaseCos && phaseSin && phaseW ? { cos: phaseCos, sin: phaseSin, w: phaseW } : null;
  const y = await restoreMagnitude(spec, magnitude, band, anchor, fine, alive, onProgress);
  if (alive && !alive()) throw new Aborted();
  if (!fine) {
    onProgress?.(1);
    return finish(y, 0, samples, taper);
  }
  const offset = fullBand ? win / 2 : 0;
  const x = fullBand ? y : padOf(y, win);
  const cells = frames * (win / 2 + 1);
  const limit = spec.phaseCues ? TUNE.fine.cueGlIters : TUNE.fine.glIters;
  const iters = Math.min(limit, Math.max(1, Math.floor(TUNE.fine.glCells / cells)));
  await glRefine(x, offset, magnitude, spec, iters, alive, p => onProgress?.(0.55 + 0.45 * p), anchor, band);
  return finish(x, win / 2 - offset, samples, taper);
}

type Quality = "fast" | "fine";

export async function synthesise(
  spec: Spectrum,
  alive?: () => boolean,
  onProgress?: (p: number) => void,
  quality: Quality = "fast",
): Promise<Samples> {
  const precision = spec.precision;
  if (precision?.valid) {
    const checkpoint = alive || onProgress ? (p: number) => {
      if (alive && !alive()) throw new Aborted();
      onProgress?.(p);
      if (alive && p < 1) return yieldTask();
    } : undefined;
    return repairPrecision(spec, { ...precision, valid: precision.valid }, quality === "fine" ? 3 : 1, checkpoint);
  }
  if (hasStrongPhase(spec))
    return synthesiseExact(spec, alive, onProgress);
  return invert(spec, alive, onProgress, quality === "fine");
}

export function paramsForImage(
  frames: number,
  rows: number,
  sr: number,
  bits: number,
  ref: number,
  exact: boolean,
): Meta {
  const clamped = Math.max(2, Math.min(rows, MAX_WIN / 2 + 1));
  const win = pow2(2 * (clamped - 1));
  const bins = Math.min(clamped, win / 2 + 1);
  const hop = Math.max(1, Math.round(win / 4));
  const count = fitImageFrames(frames, bins, hop, exact);
  return { sr, win, hop, frames: count, bins, samples: count * hop, bits, ref, exact };
}
