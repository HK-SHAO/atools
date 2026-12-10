import { readFile, writeFile } from "node:fs/promises";
import decodeOpus from "@audio/decode-opus";
import type { Samples } from "../app/lib/arrays";
import { loadDsp, warmKernel } from "../app/lib/dsp.ts";
import { imageToSpectrum, spectrumToPng } from "../app/lib/image.ts";
import { barkDistance, compare, envelopeCorr } from "../app/lib/metric.ts";
import type { Encode } from "../app/lib/params";
import { resample } from "../app/lib/resample.ts";
import { encode, hasStrongPhase, synthesise } from "../app/lib/spectrum.ts";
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
}

interface Row {
  signal: string;
  label: string;
  snr: number | null;
  corr: number | null;
  sampleSnr: number;
  conv: number | null;
  lsd: number | null;
  env: number | null;
  bark: number | null;
  peak: number;
  length: number;
  valid: boolean;
  samePhase: boolean | null;
  pngBytes: number | null;
  ms: number;
}

function sampleStats(ref: Samples, got: Samples) {
  let energy = 0;
  let error = 0;
  let peak = 0;
  let finite = true;
  for (let i = 0; i < got.length; i++) {
    const x = ref[i] ?? 0;
    const y = got[i]!;
    energy += x * x;
    error += (x - y) ** 2;
    peak = Math.max(peak, Math.abs(y));
    if (!Number.isFinite(y)) finite = false;
  }
  return {
    sampleSnr: 10 * Math.log10(Math.max(energy, 1e-30) / Math.max(error, 1e-30)),
    peak,
    valid: finite && got.length === ref.length,
  };
}

async function runCase({ signal, label, pcm, enc, stored, fine, repeat, edge }: Run): Promise<Row> {
  const t0 = performance.now();
  const ref = enc.fmax > 0 ? resample(pcm, enc.sr, enc.sr, enc.fmax) : pcm;
  let spec = await encode(ref, enc.sr, enc);
  let pngBytes: number | null = null;
  if (stored) {
    const png = await spectrumToPng(spec);
    pngBytes = png.size;
    spec = (await imageToSpectrum(png, "spectrogram.png")).spec;
  }
  let got = await synthesise(spec, undefined, undefined, fine ? "fine" : "fast");
  if (repeat) got = await synthesise(await encode(got, enc.sr, enc));
  const ms = performance.now() - t0;
  const stats = sampleStats(ref, got);
  let samePhase: boolean | null = null;
  if (stored && enc.mode === "exact") {
    const refined = await synthesise(spec, undefined, undefined, "fine");
    samePhase = hasStrongPhase(spec) && refined.length === got.length && refined.every((x, i) => x === got[i]);
  }
  const metrics = edge ? null : compare(ref, got);
  return {
    signal, label, ...stats,
    length: got.length,
    snr: metrics?.snr ?? null,
    corr: metrics?.corr ?? null,
    conv: metrics?.conv ?? null,
    lsd: metrics?.lsd ?? null,
    env: edge ? null : envelopeCorr(ref, got, enc.sr),
    bark: edge ? null : barkDistance(ref, got, enc.sr),
    samePhase,
    pngBytes,
    ms,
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
const odd = new Float32Array(127);
odd[0] = 0.28;
odd[31] = -0.35;
odd[126] = 0.45;
const silent = new Float32Array(8193);
const sustained = tone(96000, 32769);
const duet = mixed(44100, 32769);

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
);

const spectralGates = [
  { signal: "voice", label: "compact 8k 8bit", lsd: 6, conv: -12, env: 0.9 },
  { signal: "harsh", label: "compact 8k 8bit", lsd: 5, conv: -6, env: 0.9 },
  { signal: "music", label: "compact 8k 8bit", lsd: 5, conv: -15, env: 0.8 },
  { signal: "music", label: "compact 8k 4bit", lsd: 20, conv: -6, env: 0.62 },
  { signal: "transients", label: "compact 16k 2bit", lsd: 30, conv: -2, env: 0.95 },
  { signal: "demo", label: "compact fast", lsd: 3, conv: -18, env: 0.95 },
  { signal: "demo", label: "compact fine", lsd: 2, conv: -20, env: 0.965 },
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
      check(row.samePhase && row.sampleSnr >= 65,
        `${row.signal} ${row.label}: ${row.sampleSnr.toFixed(1)} dB sample SNR (≥65), intact phase in both modes`);
    }
  }

  for (const limit of spectralGates) {
    const row = rows.find(r => r.signal === limit.signal && r.label === limit.label);
    const pass = row !== undefined && row.lsd !== null && row.conv !== null && row.env !== null &&
      row.lsd <= limit.lsd && row.conv <= limit.conv && row.env >= limit.env;
    check(pass, `${limit.signal} ${limit.label}: LSD ≤${limit.lsd}, convergence ≤${limit.conv}, envelope ≥${limit.env}`);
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
  console.log("Source        Case                   SNR@0  aligned SNR    Corr    Conv     LSD     Env   Bark   PNG KiB       ms");
  for (const row of rows)
    console.log(
      row.signal.padEnd(14) + row.label.padEnd(22) +
      metric(row.sampleSnr, 1).padStart(6) + metric(row.snr, 1).padStart(13) + metric(row.corr, 3).padStart(8) +
      metric(row.conv, 1).padStart(8) + metric(row.lsd, 1).padStart(8) + metric(row.env, 3).padStart(8) +
      metric(row.bark, 2).padStart(7) + metric(row.pngBytes === null ? null : row.pngBytes / 1024, 1).padStart(10) +
      metric(row.ms, 1).padStart(9),
    );
}
if (process.argv.includes("--gate")) {
  console.log("\nQuality gates (errors in dB)");
  process.exitCode = gate(rows) ? 0 : 1;
}
