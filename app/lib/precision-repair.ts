import type { Samples } from "./arrays.ts";
import { precisionDecoder, type Precision } from "./precision.ts";
import type { Spectrum } from "./spectrum.ts";
import { Frames, overlapGain } from "./stft.ts";

const BLOCK = 1 << 18;
const PROJECTION_CELLS = 8_000_000;
const CHECKPOINT_MS = 12;
const TURN = 65536;

interface Region {
  first: number;
  last: number;
  start: number;
  end: number;
}

function regionsOf(damaged: Uint16Array, count: number, hop: number, half: number, samples: number): Region[] {
  const regions: Region[] = [];
  for (let i = 0; i < count; i++) {
    const center = damaged[i]! * hop;
    const start = Math.max(0, center - half);
    const end = Math.min(samples, center + half);
    if (end <= start) continue;
    const previous = regions.at(-1);
    if (previous && start <= previous.end) {
      previous.last = i + 1;
      previous.end = end;
    } else {
      regions.push({ first: i, last: i + 1, start, end });
    }
  }
  return regions;
}

function phaseContinuation(
  levels: Uint8Array,
  valid: Uint8Array,
  angle: Uint16Array,
  bins: number,
  frames: number,
  hop: number,
  win: number,
) {
  const gaps: ({ left: number; right: number; level: number; phase: number; step: number } | undefined)[] = [];
  const known = (i: number) => (valid[i >>> 3]! & (1 << (i & 7))) !== 0;
  return (frame: number, bin: number, level: number): number | undefined => {
    let gap = gaps[bin];
    if (!gap || frame <= gap.left || frame >= gap.right) {
      let left = frame - 1;
      let right = frame + 1;
      while (left >= 0 && !known(left * bins + bin)) left--;
      while (right < frames && !known(right * bins + bin)) right++;
      gap = { left, right, level: -1, phase: 0, step: 0 };
      gaps[bin] = gap;
      if (left < 1 || right + 1 >= frames) return undefined;
      const a = left * bins + bin;
      const b = right * bins + bin;
      const a0 = a - bins;
      const b1 = b + bins;
      if (!known(a0) || !known(b1) || !levels[a]! || !levels[b]! ||
        Math.abs(levels[a]! - levels[a0]!) > 6 || Math.abs(levels[b1]! - levels[b]!) > 6 ||
        Math.abs(levels[a]! - levels[b]!) > 12) return undefined;

      const carrier = (bin * hop * TURN) / win;
      const unwrap = (delta: number, expected: number) => delta + TURN * Math.round((expected - delta) / TURN);
      const stepA = unwrap(angle[a]! - angle[a0]!, carrier);
      const stepB = unwrap(angle[b1]! - angle[b]!, carrier);
      if (Math.abs(stepA - stepB) > 512) return undefined;
      const span = right - left;
      const step = unwrap(angle[b]! - angle[a]!, span * (stepA + stepB) / 2) / span;
      if (Math.abs(step - stepA) > 512 || Math.abs(step - stepB) > 512) return undefined;
      gap.level = (levels[a]! + levels[b]!) / 2;
      gap.phase = angle[a]!;
      gap.step = step;
    }
    return gap.level > 0 && Math.abs(gap.level - level) <= 18
      ? Math.round(gap.phase + gap.step * (frame - gap.left)) & (TURN - 1)
      : undefined;
  };
}

export async function repairPrecision(
  { meta, levels }: Pick<Spectrum, "meta" | "levels">,
  { low, angle, valid }: Precision & { valid: Uint8Array<ArrayBuffer> },
  passes: 1 | 3,
  checkpoint?: (progress: number) => void | Promise<void>,
): Promise<Samples> {
  const { win, hop, bins, frames, samples, ref } = meta;
  const half = win / 2;
  const scale = (win / 4) * Math.exp(Math.min(240, Math.max(-900, ref)) * (Math.LN10 / 20));
  const { magnitude, cos, sin } = precisionDecoder();
  const base = new Float32Array(samples);
  const damaged = new Uint16Array(frames);
  let count = 0;

  if (checkpoint) await checkpoint(0);
  const core = new Frames(win);
  try {
    let { re, im } = core.data();
    let next = Date.now() + CHECKPOINT_MS;
    for (let f = 0; f < frames; f++) {
      let missing = false;
      const row = f * bins;
      for (let b = 0; b < bins; b++) {
        const i = row + b;
        if ((valid[i >>> 3]! & (1 << (i & 7))) !== 0) {
          const mag = magnitude[(levels[i]! << 8) | low[i]!]! * scale;
          const a = angle[i]!;
          re[b] = mag * cos[a]!;
          im[b] = mag * sin[a]!;
        } else {
          missing ||= levels[i]! !== 0;
          re[b] = 0;
          im[b] = 0;
        }
      }
      if (missing) damaged[count++] = f;
      core.add(base, f * hop - half, bins);
      if (checkpoint && (f & 15) === 15 && Date.now() >= next) {
        await checkpoint(0.4 * (f + 1) / frames);
        ({ re, im } = core.data());
        next = Date.now() + CHECKPOINT_MS;
      }
    }

    const gain = overlapGain(win, hop, frames, samples + half, 1e-12);
    for (let i = 0; i < samples; i++) base[i] = base[i]! * gain(i + half);

    const regions = regionsOf(damaged, count, hop, half, samples);
    if (!regions.length) {
      if (checkpoint) await checkpoint(1);
      return base;
    }

    const iterations = Math.min(passes, Math.max(1, Math.floor(PROJECTION_CELLS / (count * core.bins))));
    const halo = iterations * win;
    const longest = regions.reduce((max, region) => Math.max(max, region.end - region.start), 0);
    const out = longest > BLOCK ? base.slice() : base;
    const size = Math.min(longest, BLOCK + 2 * halo);
    const deltas = [new Float32Array(size)];
    if (iterations > 1) deltas.push(new Float32Array(size));

    const lower = new Float64Array(256);
    const upper = new Float64Array(256);
    for (let i = 1; i < 256; i++) {
      lower[i] = magnitude[i << 8]! * scale;
      upper[i] = magnitude[(i << 8) | 255]! * scale;
    }

    const total = regions.reduce((sum, region) => sum + region.end - region.start, 0);
    const continuePhase = phaseContinuation(levels, valid, angle, bins, frames, hop, win);
    const carrier = hop * (TURN / win);
    let painted = 0;
    if (checkpoint) {
      await checkpoint(0.4);
      ({ re, im } = core.data());
      next = Date.now() + CHECKPOINT_MS;
    }
    for (const region of regions) {
      let f0 = region.first;
      let f1 = f0;
      for (let start = region.start; start < region.end; start += BLOCK) {
        const end = Math.min(region.end, start + BLOCK);
        const a = Math.max(region.start, start - halo);
        const b = Math.min(region.end, end + halo);
        while (f0 < region.last && damaged[f0]! * hop + half <= a) f0++;
        while (f1 < region.last && damaged[f1]! * hop - half < b) f1++;

        let signal = base.subarray(a, b);
        for (let it = 0; it < iterations; it++) {
          const delta = deltas[it & 1]!.subarray(0, b - a);
          delta.fill(0);
          for (let j = f0; j < f1; j++) {
            const f = damaged[j]!;
            const at = f * hop - half - a;
            const row = f * bins;
            core.analyse(signal, at);
            for (let k = 0; k < bins; k++) {
              const i = row + k;
              const level = levels[i]!;
              if (!level || (valid[i >>> 3]! & (1 << (i & 7))) !== 0) {
                re[k] = 0;
                im[k] = 0;
              } else {
                const mag = Math.sqrt(re[k]! ** 2 + im[k]! ** 2);
                const target = Math.max(lower[level]!, Math.min(upper[level]!, mag));
                const continued = mag < lower[level]! / 3 ? continuePhase(f, k, level) : undefined;
                if (continued === undefined && mag > 0) {
                  const factor = target / mag;
                  re[k] = re[k]! * factor;
                  im[k] = im[k]! * factor;
                } else {
                  const phase = continued ?? ((f * k * carrier +
                    (k > 0 && k < half ? Math.imul(k, 0x9e3779b9) >>> 16 : 0)) & (TURN - 1));
                  re[k] = target * cos[phase]!;
                  im[k] = target * sin[phase]!;
                }
              }
            }
            core.add(delta, at, bins);
            if (checkpoint && (j & 15) === 15 && Date.now() >= next) {
              const fraction = (it + (j + 1 - f0) / (f1 - f0)) / iterations;
              await checkpoint(0.4 + 0.6 * (painted + (end - start) * fraction) / total);
              ({ re, im } = core.data());
              next = Date.now() + CHECKPOINT_MS;
            }
          }
          if (it + 1 === iterations) {
            for (let i = start; i < end; i++) out[i] = base[i]! + delta[i - a]! * gain(i + half);
          } else {
            for (let i = a; i < b; i++) delta[i - a] = base[i]! + delta[i - a]! * gain(i + half);
            signal = delta;
          }
        }
        painted += end - start;
      }
    }
    if (checkpoint) await checkpoint(1);
    return out;
  } finally {
    core.close();
  }
}
