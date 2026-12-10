import { readFile, writeFile } from "node:fs/promises";
import decodeAmr from "@audio/decode-amr";
import decodeOpus from "@audio/decode-opus";
import type { Samples } from "../app/lib/arrays";
import { loadDsp, warmKernel } from "../app/lib/dsp.ts";
import { imageToSpectrum, spectrumToPng } from "../app/lib/image.ts";
import { align, barkDistance, envelopeCorr, spectralDistance } from "../app/lib/metric.ts";
import type { Encode } from "../app/lib/params";
import { resample } from "../app/lib/resample.ts";
import { encode, hasStrongPhase, synthesise, type Spectrum } from "../app/lib/spectrum.ts";
import { compileWasm } from "../scripts/moon.ts";

warmKernel(await loadDsp(compileWasm()));

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  };
}

const env = (t: number, period: number, duty: number): number => {
  const p = t % period;
  return p < period * duty ? Math.sin((Math.PI / 2) * (p / (period * duty))) : 0;
};

function voice(sr: number, seconds: number): Samples {
  const n = Math.floor(sr * seconds);
  const x = new Float32Array(n);
  const noise = rng(0x1234);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f0 = 180 * Math.pow(2, 0.12 * Math.sin(2 * Math.PI * 2.3 * t));
    let v = 0;
    for (let h = 1; h <= 4; h++) v += (0.9 / h) * Math.sin(2 * Math.PI * f0 * h * t);
    x[i] = 0.35 * v * env(t, 0.42, 0.72) + 0.004 * noise();
  }
  return x as Samples;
}

function music(sr: number, seconds: number): Samples {
  const n = Math.floor(sr * seconds);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const amp = 0.3 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.5 * t));
    x[i] =
      amp *
      (Math.sin(2 * Math.PI * 261.6 * t) +
        0.8 * Math.sin(2 * Math.PI * 329.6 * t) +
        0.6 * Math.sin(2 * Math.PI * 392.0 * t)) *
      Math.exp(-((t % 1.2) * 1.5));
  }
  return x as Samples;
}

function harsh(sr: number, seconds: number): Samples {
  const n = Math.floor(sr * seconds);
  const x = new Float32Array(n);
  const noise = rng(0xbeef);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = 0;
    if (t % 1 < 0.18) v += 0.5 * noise();
    if (Math.abs((t % 0.5) - 0.25) < 0.0015) v += 0.9 * (i % 2 ? 1 : -1);
    const sweepT = t % 1.3;
    if (sweepT < 0.9)
      v += 0.3 * Math.sin(2 * Math.PI * (200 + (3300 * sweepT * sweepT) / 0.81) * sweepT);
    x[i] = v;
  }
  return x as Samples;
}

function tone(sr: number, samples: number): Samples {
  return Float32Array.from({ length: samples }, (_, i) =>
    0.69 * Math.sin((2 * Math.PI * 377.13 * i) / sr + 0.61));
}

function mixed(sr: number, samples: number): Samples {
  return Float32Array.from({ length: samples }, (_, i) => {
    const t = i / sr;
    const left = 0.62 * Math.sin(2 * Math.PI * 277.18 * t);
    const right = 0.41 * Math.sin(2 * Math.PI * 523.25 * t + 0.7);
    return ((left + right) / 2) * Math.min(1, i / 193, (samples - i - 1) / 233);
  });
}

function chirp(sr: number, seconds: number): Samples {
  const noise = rng(0x4c11db7);
  const slope = (0.37 * sr - 91) / seconds;
  return Float32Array.from({ length: Math.round(sr * seconds) + 3 }, (_, i) => {
    const t = i / sr;
    const rising = Math.sin(2 * Math.PI * (91 + slope * t / 2) * t);
    const falling = Math.sin(2 * Math.PI * (0.23 * sr - slope * t / 3) * t + 0.3);
    const burst = t % 0.192 < 0.051 ? 0.09 * noise() : 0;
    return 0.31 * rising * env(t, 0.49, 0.8) + 0.12 * falling * env(t, 0.31, 0.68) + burst;
  });
}

async function speech(): Promise<{ sr: number; pcm: Samples }> {
  const bytes = await readFile(new URL("../fixtures/speech-nb.amr", import.meta.url));
  const { sampleRate: sr, channelData } = await decodeAmr(bytes);
  return { sr, pcm: Float32Array.from(channelData[0]!.subarray(sr, 3 * sr + 7)) };
}

async function demo(): Promise<{ sr: number; pcm: Samples }> {
  const bytes = await readFile(new URL("../app/assets/demo.ogg", import.meta.url));
  const { sampleRate: sr, channelData } = await decodeOpus(bytes);
  const at = Math.round(sr * 0.45);
  const count = Math.min(channelData[0]!.length - at, Math.round(sr * 1.5) + 1);
  const pcm = new Float32Array(count);
  for (const channel of channelData)
    for (let i = 0; i < count; i++) pcm[i] = pcm[i]! + channel[at + i]! / channelData.length;
  return { sr, pcm };
}

function config(mode: Encode["mode"], sr: number, fineness: Encode["fineness"] = 1, bits = 8, fmax = 0): Encode {
  return { mode, sr, fineness, bits, fmax, start: 0, end: 0 };
}

interface Run {
  signal: string;
  label: string;
  pcm: Samples;
  enc: Encode;
  stored?: boolean;
  fine?: boolean;
  repeat?: boolean;
  edge?: boolean;
  damage?: "magnitude" | "no phase" | "partial phase";
  transients?: number[];
  withoutCues?: boolean;
}

interface Row {
  signal: string;
  label: string;
  snr: number | null;
  corr: number | null;
  lagMs: number | null;
  envelopeLagMs: number | null;
  sampleSnr: number;
  levelDb: number | null;
  conv: number | null;
  lsd: number | null;
  env: number | null;
  bark: number | null;
  peak: number;
  length: number;
  valid: boolean;
  samePhase: boolean | null;
  cueBytes: number | null;
  pngBytes: number | null;
  ms: number;
  restoreMs: number;
  peakDriftMs: number | null;
  transientLeakDb: number | null;
}

function sampleStats(ref: Samples, got: Samples) {
  let energy = 0;
  let error = 0;
  let peak = 0;
  let measured = 0;
  let finite = true;
  for (let i = 0; i < got.length; i++) {
    const x = ref[i] ?? 0;
    const y = got[i]!;
    energy += x * x;
    error += (x - y) ** 2;
    measured += y * y;
    peak = Math.max(peak, Math.abs(y));
    if (!Number.isFinite(y)) finite = false;
  }
  return {
    sampleSnr: 10 * Math.log10(Math.max(energy, 1e-30) / Math.max(error, 1e-30)),
    levelDb: energy > 0 ? 10 * Math.log10(Math.max(measured / energy, 1e-30)) : null,
    peak,
    valid: finite && got.length === ref.length,
  };
}

function impair(spec: Spectrum, damage: NonNullable<Run["damage"]>): Spectrum {
  const { meta, levels, precision } = spec;
  const random = rng(0x243f6a88);
  if (damage === "magnitude") {
    const dirty = levels.slice();
    for (let f = 0; f < meta.frames; f++) {
      for (let b = 0; b < meta.bins; b++) {
        const x = random();
        const i = f * meta.bins + b;
        if (f % 61 === 35) dirty[i] = Math.round(dirty[i]! * 0.25);
        else if (x > 0.988) dirty[i] = Math.min(255, dirty[i]! + Math.round(12 + 32 * Math.abs(random())));
      }
    }
    return { ...spec, levels: dirty, phaseCues: undefined };
  }
  if (damage === "no phase") return { ...spec, precision: undefined, phaseCues: undefined };
  if (!precision) throw new Error("Phase damage requires original phase");
  const phaseCos = new Uint8Array(levels.length);
  const phaseSin = new Uint8Array(levels.length);
  const phaseW = new Uint8Array(levels.length);
  for (let f = 0; f < meta.frames; f++) {
    const burst = f % 29 >= 17 && f % 29 <= 21;
    for (let b = 0; b < meta.bins; b++) {
      const i = f * meta.bins + b;
      const corrupted = burst || random() > 0.78;
      const phase = corrupted ? random() * Math.PI : precision.angle[i]! * Math.PI / 32768 + random() * 0.06;
      phaseCos[i] = Math.round(127.5 * (1 + Math.cos(phase)));
      phaseSin[i] = Math.round(127.5 * (1 + Math.sin(phase)));
      phaseW[i] = corrupted ? (burst ? 24 : 0) : 210;
    }
  }
  return { ...spec, precision: undefined, phaseCues: undefined, phaseCos, phaseSin, phaseW, phaseWeak: true };
}

function envelopeLag(ref: Samples, got: Samples, sr: number): number | null {
  const stride = Math.max(1, Math.round(sr * 0.005));
  const count = Math.floor(Math.min(ref.length, got.length) / stride);
  if (count < 6) return null;
  const envelope = (pcm: Samples): Samples => {
    const out = new Float32Array(count);
    let mean = 0;
    for (let i = 0; i < count; i++) {
      let energy = 0;
      for (let j = i * stride; j < (i + 1) * stride; j++) energy += pcm[j]! ** 2;
      out[i] = Math.sqrt(energy / stride);
      mean += out[i]!;
    }
    mean /= count;
    for (let i = 0; i < count; i++) out[i] = out[i]! - mean;
    return out;
  };
  const { corr, lag } = align(envelope(ref), envelope(got), Math.min(10, (count - 1) >> 2));
  return corr >= 0.2 ? lag * stride * 1000 / sr : null;
}

function transientStats(got: Samples, events: number[], sr: number) {
  const tolerance = Math.round(sr * 0.005);
  let drift = 0;
  let inside = 0;
  let outside = 0;
  let event = 0;
  let peak = -1;
  let peakAt = 0;
  for (let i = 0; i < got.length; i++) {
    const midpoint = (events[event]! + (events[event + 1] ?? Infinity)) / 2;
    if (i >= midpoint) {
      drift = Math.max(drift, Math.abs(peakAt - events[event]!));
      event++;
      peak = -1;
    }
    const energy = got[i]! ** 2;
    if (energy > peak) {
      peak = energy;
      peakAt = i;
    }
    if (Math.abs(i - events[event]!) <= tolerance) inside += energy;
    else outside += energy;
  }
  drift = Math.max(drift, Math.abs(peakAt - events[event]!));
  return {
    peakDriftMs: drift * 1000 / sr,
    transientLeakDb: 10 * Math.log10(Math.max(outside, 1e-30) / Math.max(inside + outside, 1e-30)),
  };
}

async function runCase({ signal, label, pcm, enc, stored, fine, repeat, edge, damage, transients, withoutCues }: Run): Promise<Row> {
  const t0 = performance.now();
  const ref = enc.fmax > 0 ? resample(pcm, enc.sr, enc.sr, enc.fmax) : pcm;
  let spec = await encode(ref, enc.sr, enc);
  if (withoutCues) spec = { ...spec, phaseCues: undefined };
  let pngBytes: number | null = null;
  if (stored) {
    const png = await spectrumToPng(spec);
    pngBytes = png.size;
    spec = (await imageToSpectrum(png, "spectrogram.png")).spec;
  }
  if (damage) spec = impair(spec, damage);
  const restoreStart = performance.now();
  let got = await synthesise(spec, undefined, undefined, fine ? "fine" : "fast");
  const restoreMs = performance.now() - restoreStart;
  if (repeat) got = await synthesise(await encode(got, enc.sr, enc));
  const ms = performance.now() - t0;
  const stats = sampleStats(ref, got);
  let samePhase: boolean | null = null;
  if (stored && enc.mode === "exact" && !damage) {
    const refined = await synthesise(spec, undefined, undefined, "fine");
    samePhase = hasStrongPhase(spec) && refined.length === got.length && refined.every((x, i) => x === got[i]);
  }
  const fit = edge ? null : align(ref, got, Math.floor(Math.min(ref.length, got.length) / 4));
  const spectral = edge ? null : spectralDistance(ref, got);
  return {
    signal, label, ...stats,
    length: got.length,
    snr: fit?.snr ?? null,
    corr: fit?.corr ?? null,
    lagMs: fit ? fit.lag * 1000 / enc.sr : null,
    envelopeLagMs: edge ? null : envelopeLag(ref, got, enc.sr),
    conv: spectral?.conv ?? null,
    lsd: spectral?.lsd ?? null,
    env: edge ? null : envelopeCorr(ref, got, enc.sr),
    bark: edge ? null : barkDistance(ref, got, enc.sr),
    samePhase,
    cueBytes: spec.phaseCues?.length ?? null,
    pngBytes,
    ms,
    restoreMs,
    ...(transients ? transientStats(got, transients, enc.sr) : { peakDriftMs: null, transientLeakDb: null }),
  };
}

const runs: Run[] = [];
const seconds = 2.5;

for (const [signal, material] of [["voice", voice], ["music", music], ["harsh", harsh]] as const) {
  const pcm8 = material(8000, seconds);
  runs.push(
    { signal, label: "exact 8k", pcm: pcm8, enc: config("exact", 8000) },
    { signal, label: "compact 8k 8bit", pcm: pcm8, enc: config("compact", 8000) },
    { signal, label: "compact 8k 4bit", pcm: pcm8, enc: config("compact", 8000, 1, 4) },
    { signal, label: "compact 16k 8bit", pcm: material(16000, seconds), enc: config("compact", 16000) },
    { signal, label: "compact 8k 8bit x2", pcm: pcm8, enc: config("compact", 8000), repeat: true },
    { signal, label: "compact 8k fine", pcm: pcm8, enc: config("compact", 8000), fine: true },
  );
}

const clip = await demo();
const spoken = await speech();
const odd = new Float32Array(127);
odd[0] = 0.28;
odd[31] = -0.35;
odd[126] = 0.45;
const silent = new Float32Array(8193);
const sustained = tone(96000, 32769);
const duet = mixed(44100, 32769);
const sweep = chirp(44100, 1.13);
const pulses = new Float32Array(16_001);
const events = [161, 2047, 4301, 7991, 12387, 15871];
for (const [i, index] of events.entries()) pulses[index] = [0.76, -0.31, 0.48, -0.23, 0.69, -0.52][i]!;

runs.push(
  { signal: "edge impulse", label: "PNG 8k / 256", pcm: odd, enc: config("exact", 8000, 0), stored: true, edge: true },
  { signal: "transients", label: "PNG 16k / 512", pcm: harsh(16000, 0.75), enc: config("exact", 16000, 1), stored: true },
  { signal: "demo", label: `PNG ${clip.sr / 1000}k / 1024`, pcm: clip.pcm, enc: config("exact", clip.sr, 2), stored: true },
  { signal: "mixed chord", label: "PNG 44.1k / 2048", pcm: duet, enc: config("exact", 44100, 3), stored: true },
  { signal: "steady tone", label: "PNG 96k / 4096", pcm: sustained, enc: config("exact", 96000, 4), stored: true },
  { signal: "mixed chord", label: "compact cutoff 6k", pcm: duet, enc: config("compact", 44100, 3, 8, 6000) },
  { signal: "transients", label: "compact 16k 2bit", pcm: harsh(16000, 0.75), enc: config("compact", 16000, 0, 2) },
  { signal: "demo", label: "compact fast", pcm: clip.pcm, enc: config("compact", clip.sr, 2) },
  { signal: "demo", label: "compact fine", pcm: clip.pcm, enc: config("compact", clip.sr, 2), fine: true },
  { signal: "silence", label: "PNG exact", pcm: silent, enc: config("exact", 48000, 2), stored: true, edge: true },
  { signal: "silence", label: "compact", pcm: silent, enc: config("compact", 48000, 2), edge: true },
  { signal: "single sample", label: "compact", pcm: new Float32Array([0.2]), enc: config("compact", 8000, 0), edge: true },
  { signal: "impulse train", label: "compact fast", pcm: pulses, enc: config("compact", 16000, 2), transients: events },
  { signal: "impulse train", label: "compact fine", pcm: pulses, enc: config("compact", 16000, 2), fine: true, transients: events },
  { signal: "noisy chirps", label: "compact fast", pcm: sweep, enc: config("compact", 44100, 2) },
  { signal: "noisy chirps", label: "compact fine", pcm: sweep, enc: config("compact", 44100, 2), fine: true },
  { signal: "noisy chirps", label: "compact cutoff 3k", pcm: sweep, enc: config("compact", 44100, 4, 8, 3000), fine: true },
  { signal: "quiet chirps", label: "PNG 44.1k / 1024", pcm: sweep.map(x => x * 1e-8), enc: config("exact", 44100, 2), stored: true },
  { signal: "AMR speech", label: "compact fast", pcm: spoken.pcm, enc: config("compact", spoken.sr, 1), stored: true },
  { signal: "AMR speech", label: "compact fine", pcm: spoken.pcm, enc: config("compact", spoken.sr, 1), fine: true },
  { signal: "AMR speech", label: "corrupted magnitude", pcm: spoken.pcm, enc: config("compact", spoken.sr, 1), damage: "magnitude", fine: true },
  { signal: "AMR speech", label: "discarded phase", pcm: spoken.pcm, enc: config("exact", spoken.sr, 1), damage: "no phase", fine: true },
  { signal: "AMR speech", label: "partial phase", pcm: spoken.pcm, enc: config("exact", spoken.sr, 1), damage: "partial phase", fine: true },
);

for (const [signal, sr, pcm] of [
  ["cue demo", clip.sr, clip.pcm],
  ["cue tone", 16000, tone(16000, 16001)],
] as const) {
  for (const bits of [2, 8]) {
    const enc = config("compact", sr, 2, bits);
    runs.push(
      { signal, label: `${bits}-bit PNG cues`, pcm, enc, stored: true },
      { signal, label: `${bits}-bit PNG no cues`, pcm, enc, stored: true, withoutCues: true },
    );
  }
}

const spectralGates = [
  { signal: "voice", label: "compact 8k 8bit", lsd: 6, conv: -12, env: 0.9 },
  { signal: "harsh", label: "compact 8k 8bit", lsd: 5, conv: -6, env: 0.9 },
  { signal: "music", label: "compact 8k 8bit", lsd: 5, conv: -15, env: 0.8 },
  { signal: "music", label: "compact 8k 4bit", lsd: 20, conv: -6, env: 0.62 },
  { signal: "transients", label: "compact 16k 2bit", lsd: 30, conv: -2, env: 0.95 },
  { signal: "demo", label: "compact fast", lsd: 3, conv: -18, env: 0.95 },
  { signal: "demo", label: "compact fine", lsd: 2, conv: -20, env: 0.965 },
  { signal: "noisy chirps", label: "compact fast", lsd: 2.8, conv: -25, env: 0.98 },
  { signal: "noisy chirps", label: "compact fine", lsd: 2.4, conv: -26, env: 0.98 },
  { signal: "noisy chirps", label: "compact cutoff 3k", lsd: 8.0, conv: -8, env: 0.78 },
  { signal: "AMR speech", label: "compact fast", lsd: 4.1, conv: -22, env: 0.96 },
  { signal: "AMR speech", label: "compact fine", lsd: 3.5, conv: -24, env: 0.96 },
  { signal: "AMR speech", label: "corrupted magnitude", lsd: 4.1, conv: -13, env: 0.94 },
] as const;

const cueGates = [
  { signal: "cue demo", bits: 2, snr: 3, improvement: 4 },
  { signal: "cue demo", bits: 8, snr: 4, improvement: 6 },
  { signal: "cue tone", bits: 2, snr: 7, improvement: 10 },
  { signal: "cue tone", bits: 8, snr: 18, improvement: 10 },
] as const;

function gate(rows: Row[]): boolean {
  let ok = true;
  function check(pass: boolean, detail: string) {
    if (!pass) ok = false;
    console.log(`  ${pass ? "✓" : "✗"} ${detail}`);
  }

  for (const row of rows) {
    if (!row.valid || (row.signal !== "silence" && row.peak <= 0))
      check(false, `${row.signal} / ${row.label}: invalid length, silent, or non-finite output`);
    if (row.signal === "silence") check(row.peak === 0, `${row.label}: silent input has peak ${row.peak}`);
    if (row.signal === "single sample")
      check(Math.abs(row.peak - 0.2) < 0.025, `${row.label}: single-sample amplitude ${row.peak.toFixed(3)}`);
    if (row.samePhase !== null && row.signal !== "silence") {
      check(row.samePhase && row.sampleSnr >= 75 && (row.lagMs === 0 || row.lagMs === null),
        `${row.signal} ${row.label}: ${row.sampleSnr.toFixed(1)} dB sample SNR (≥75), intact aligned phase in both modes`);
    }
    if (row.peakDriftMs !== null && row.transientLeakDb !== null) {
      const fine = row.label === "compact fine";
      const pass = row.peakDriftMs <= (fine ? 5 : 7) && row.transientLeakDb <= (fine ? -12 : -10);
      check(pass, `${row.signal} ${row.label}: ${row.peakDriftMs.toFixed(2)} ms worst drift, ${row.transientLeakDb.toFixed(1)} dB outside ±5 ms`);
    }
    if (row.label === "corrupted magnitude" || row.label === "partial phase") {
      check(row.envelopeLagMs !== null && Math.abs(row.envelopeLagMs) <= 10 && row.levelDb !== null &&
        Math.abs(row.levelDb) <= 3, `${row.signal} ${row.label}: envelope lag ≤10 ms and gain error ≤3 dB`);
    }
    if (row.label === "partial phase")
      check(row.sampleSnr >= 14 && row.lagMs === 0, `${row.signal} ${row.label}: ${row.sampleSnr.toFixed(2)} dB sample SNR at zero lag`);
  }

  for (const limit of spectralGates) {
    const row = rows.find(r => r.signal === limit.signal && r.label === limit.label);
    const pass = row !== undefined && row.lsd !== null && row.conv !== null && row.env !== null &&
      row.lsd <= limit.lsd && row.conv <= limit.conv && row.env >= limit.env;
    check(pass, `${limit.signal} ${limit.label}: LSD ≤${limit.lsd}, convergence ≤${limit.conv}, envelope ≥${limit.env}`);
  }
  for (const { signal, bits, snr, improvement } of cueGates) {
    const withCues = rows.find(r => r.signal === signal && r.label === `${bits}-bit PNG cues`);
    const without = rows.find(r => r.signal === signal && r.label === `${bits}-bit PNG no cues`);
    const delta = (withCues?.sampleSnr ?? -Infinity) - (without?.sampleSnr ?? Infinity);
    const extra = (withCues?.pngBytes ?? 0) - (without?.pngBytes ?? 0);
    const pass = !!withCues?.cueBytes && without?.cueBytes === null && extra > 0 &&
      withCues.sampleSnr >= snr && delta >= improvement;
    check(pass, `${signal} ${bits}-bit: ${delta.toFixed(1)} dB zero-lag SNR gain, ${extra} added PNG bytes`);
  }
  return ok;
}

const rows: Row[] = [];
for (const run of runs) rows.push(await runCase(run));

const jsonPath = process.argv.find(arg => arg.startsWith("--json="))?.slice(7);
if (jsonPath) {
  await writeFile(jsonPath, JSON.stringify(rows, null, 2) + "\n");
} else {
  const metric = (x: number | null, digits: number) => x === null ? "—" : x.toFixed(digits);
  console.log("Source        Case                   SNR@0  aligned SNR    Corr    Conv     LSD     Env   Bark  Lag ms Env lag  Drift    Leak   PNG KiB  Synthesis");
  for (const row of rows)
    console.log(
      row.signal.padEnd(14) + row.label.padEnd(22) +
      metric(row.sampleSnr, 1).padStart(6) + metric(row.snr, 1).padStart(13) + metric(row.corr, 3).padStart(8) +
      metric(row.conv, 1).padStart(8) + metric(row.lsd, 1).padStart(8) + metric(row.env, 3).padStart(8) +
      metric(row.bark, 2).padStart(7) + metric(row.lagMs, 1).padStart(8) + metric(row.envelopeLagMs, 1).padStart(8) +
      metric(row.peakDriftMs, 1).padStart(7) + metric(row.transientLeakDb, 1).padStart(8) +
      metric(row.pngBytes === null ? null : row.pngBytes / 1024, 1).padStart(10) + metric(row.restoreMs, 1).padStart(11),
    );
}
if (process.argv.includes("--gate")) {
  console.log("\nQuality gates (errors in dB)");
  process.exitCode = gate(rows) ? 0 : 1;
}
