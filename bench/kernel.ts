import type { Samples } from "../app/lib/arrays";
import { loadDsp, warmKernel } from "../app/lib/dsp.ts";
import type { Encode } from "../app/lib/params.ts";
import { resample } from "../app/lib/resample.ts";
import { encode, synthesise } from "../app/lib/spectrum.ts";
import { compileWasm } from "../scripts/moon.ts";

const SECS = Number(process.env.SECS ?? 30);
const SRC_SR = 44100;
const RT_GATE = Number(process.env.RT_GATE ?? 0.05);
const ROUNDS = 3;
const MIB = 1 << 20;

if (!Number.isFinite(SECS) || SECS <= 0 || !Number.isFinite(RT_GATE) || RT_GATE <= 0)
  throw new Error("SECS and RT_GATE must be positive numbers");

const TERMS = [
  [220, 0.5],
  [554.37, 0.32],
  [1318.51, 0.2],
  [3087.4, 0.11],
] as const;

function material(samples: number, sr: number, broadband: boolean): Samples {
  const x = new Float32Array(samples);
  const env = 0.55 + 0.45 * Math.sin((2 * Math.PI * 0.7 * samples) / sr);
  let seed = 41;
  for (let i = 0; i < samples; i++) {
    const t = i / sr;
    let v = 0;
    for (const [hz, amp] of TERMS) v += amp * Math.sin(2 * Math.PI * hz * t);
    if (broadband) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      v += 0.6 * (seed / 0x100000000 - 0.5);
    }
    const fade = Math.min(1, i / (0.05 * sr), (samples - i) / (0.05 * sr));
    x[i] = (v / 1.6) * env * Math.max(0, fade) * 0.8;
  }
  return x;
}

const mk = (mode: Encode["mode"], fineness: Encode["fineness"], sr = 8000): Encode => ({
  mode, sr, bits: 8, fineness, fmax: 0, start: 0, end: 0,
});

interface Tier {
  label: string;
  enc: Encode;
  sourceRate?: number;
  fine?: boolean;
  broadband?: boolean;
}

const TIERS: Tier[] = [
  { label: "win256", enc: mk("compact", 0) },
  { label: "win512", enc: mk("compact", 1) },
  { label: "win1024", enc: mk("compact", 2) },
  { label: "win2048", enc: mk("compact", 3) },
  { label: "win4096", enc: mk("compact", 4) },
  { label: "win1024 exact", enc: mk("exact", 2) },
  { label: "48k compact", enc: mk("compact", 2, 48000), sourceRate: 48000 },
  { label: "48k broadband", enc: mk("compact", 2, 48000), sourceRate: 48000, broadband: true },
  { label: "96k exact", enc: mk("exact", 4, 96000), sourceRate: 96000 },
  { label: "48k refinement", enc: mk("compact", 2, 48000), sourceRate: 48000, fine: true },
];

interface Run {
  resample: number;
  encode: number;
  restore: number;
  total: number;
}

async function run(pcm: Samples, from: number, { label, enc, fine }: Tier): Promise<Run> {
  const t0 = performance.now();
  const tuned = from === enc.sr && enc.fmax <= 0 ? pcm : resample(pcm, from, enc.sr, enc.fmax);
  const t1 = performance.now();
  const spec = await encode(tuned, enc.sr, enc);
  const t2 = performance.now();
  const out = await synthesise(spec, undefined, undefined, fine ? "fine" : "fast");
  const t3 = performance.now();
  if (spec.levels.length !== spec.meta.frames * spec.meta.bins || out.length !== tuned.length)
    throw new Error(`${label} produced an invalid image shape or audio length`);
  let peak = 0;
  for (const sample of out) peak = Math.max(peak, Math.abs(sample));
  if (!Number.isFinite(peak) || peak === 0) throw new Error(`${label} returned invalid or silent audio`);
  return { resample: t1 - t0, encode: t2 - t1, restore: t3 - t2, total: t3 - t0 };
}

const bytes = compileWasm();
const sources = new Map<string, Samples>();
const ms = (n: number) => `${n.toFixed(1)}ms`.padStart(9);
const failures: string[] = [];

console.log(`DSP at ${SECS}s, refinement up to 8s, broadband up to 12s, median of ${ROUNDS} runs after warmup\n`);
console.log("Case                       Resample    Encode   Restore     Total    Real time    Wasm MiB   Growth MiB");
for (const tier of TIERS) {
  const from = tier.sourceRate ?? SRC_SR;
  const seconds = Math.min(SECS, tier.fine ? 8 : tier.broadband ? 12 : Infinity);
  const n = Math.max(1, Math.round(seconds * from));
  const key = `${from}/${n}/${Boolean(tier.broadband)}`;
  const pcm = sources.get(key) ?? material(n, from, tier.broadband ?? false);
  sources.set(key, pcm);
  const dsp = await loadDsp(bytes);
  warmKernel(dsp);
  await run(pcm, from, tier);
  const warmMiB = dsp.kernel.memory.buffer.byteLength / MIB;
  const runs: Run[] = [];
  for (let i = 0; i < ROUNDS; i++) runs.push(await run(pcm, from, tier));
  runs.sort((a, b) => a.total - b.total);
  const median = runs[ROUNDS >>> 1]!;
  const rt = median.total / (1000 * n / from);
  const heap = dsp.kernel.memory.buffer.byteLength / MIB;
  const growth = heap - warmMiB;
  const limit = tier.fine ? 0.5 : RT_GATE;
  const live = dsp.kernel.dsp_job_live();
  const passes = rt <= limit && live === 0 && growth === 0;

  console.log(
    `${tier.label.padEnd(24)}${ms(median.resample)} ${ms(median.encode)} ${ms(median.restore)} ${ms(median.total)}` +
    `${rt.toFixed(3).padStart(11)}×${heap.toFixed(1).padStart(12)}${growth.toFixed(1).padStart(13)}  ${passes ? "✓" : "✗"}`,
  );
  if (rt > limit) failures.push(`${tier.label} exceeded ${limit}× real time`);
  if (live) failures.push(`${tier.label} retained ${live} live kernel jobs`);
  if (growth) failures.push(`${tier.label} grew Wasm memory by ${growth.toFixed(1)} MiB after warmup`);
}

if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
}
