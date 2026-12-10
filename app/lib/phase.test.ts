import { beforeAll, describe, expect, test } from "vite-plus/test";
import { readWasm } from "../../scripts/moon";
import type { Samples } from "./arrays";
import { attachKernel, loadDsp, mustKernel } from "./dsp";
import { compare } from "./metric";
import { repairMagnitude, seedWithAnchor } from "./phase";
import { resample } from "./resample";
import { synthesise, type Spectrum } from "./spectrum";
import { hannOf, Frames, overlapGain } from "./stft";

const TWO_PI = Math.PI * 2;
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

beforeAll(async () => {
  attachKernel(await loadDsp(readWasm()));
});

function chirp(n: number, sr: number, from: number, to: number): Float64Array {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    x[i] = Math.sin((TWO_PI * n * (from * t + 0.5 * (to - from) * t * t)) / sr);
  }
  return x;
}

function stft(x: Float64Array, win: number, hop: number) {
  const core = new Frames(win);
  try {
    const bins = core.bins;
    const frames = Math.floor(x.length / hop) + 1;
    const pad = new Float64Array(x.length + win);
    for (let i = 0; i < x.length; i++) pad[win / 2 + i] = x[i]!;
    const mag = new Float64Array(frames * bins);
    const ph = new Float64Array(frames * bins);
    const { re, im } = core.data();
    for (let f = 0; f < frames; f++) {
      core.analyse(pad, f * hop);
      const base = f * bins;
      for (let b = 0; b < bins; b++) {
        mag[base + b] = Math.hypot(re[b]!, im[b]!);
        ph[base + b] = Math.atan2(im[b]!, re[b]!);
      }
    }
    return { mag, ph, frames, bins };
  } finally {
    core.close();
  }
}

describe("binding the initial phase", () => {
  test("phase anchors blend through the angular seam and ignore untrusted cells", () => {
    const nearPi = Math.PI - 0.2;
    const phase = Float64Array.of(nearPi, 0.3, 0.6);
    seedWithAnchor(phase, {
      cos: Uint8Array.of(3, 0, 128),
      sin: Uint8Array.of(102, 0, 128),
      w: Uint8Array.of(255, 0, 255),
    });
    expect(wrap(phase[0]! + Math.PI)).toBeGreaterThan(0);
    expect(wrap(phase[0]! + Math.PI)).toBeLessThan(0.2);
    expect(phase[1]).toBe(0.3);
    expect(phase[2]).toBe(0.6);
  });

  test("fast reconstruction uses trustworthy portions of a damaged phase band", async () => {
    const sr = 8000;
    const win = 512;
    const hop = 128;
    const original = chirp(sr, sr, 220, 1700);
    const reference = Float32Array.from(original);
    const { mag, ph, frames, bins } = stft(original, win, hop);
    const levels = Uint8Array.from(mag, m =>
      Math.min(255, Math.max(0, Math.round((120 + 20 * Math.log10(m / (win / 4))) * 255 / 120))),
    );
    const phaseCos = new Uint8Array(ph.length);
    const phaseSin = new Uint8Array(ph.length);
    const phaseW = new Uint8Array(ph.length);
    for (let i = 0; i < ph.length; i++) {
      const valid = i % 7 !== 0;
      const phase = ph[i]! + (valid ? 0.15 * Math.sin(i) : Math.PI * Math.cos(i));
      phaseCos[i] = Math.round((1 + Math.cos(phase)) * 127.5);
      phaseSin[i] = Math.round((1 + Math.sin(phase)) * 127.5);
      phaseW[i] = valid ? 192 : 0;
    }
    const spec: Spectrum = {
      meta: { sr, win, hop, frames, bins, samples: reference.length, bits: 0, ref: 0, exact: true },
      levels,
      phaseCos: null,
      phaseSin: null,
    };
    const without = await synthesise(spec);
    const anchored = await synthesise({ ...spec, phaseCos, phaseSin, phaseW, phaseWeak: true });
    expect(compare(reference, anchored).snr).toBeGreaterThan(compare(reference, without).snr + 2);
  });
});

describe("compact magnitude repairs", () => {
  const bins = 8;
  const frame = Uint8Array.of(15, 35, 175, 190, 170, 155, 35, 15);

  test("limits an isolated spike without modifying the supplied magnitudes or a sustained ridge", () => {
    const frames = 9;
    const clean = new Uint8Array(frames * bins);
    for (let i = 0; i < frames; i++) clean.set(frame, i * bins);
    expect(repairMagnitude(clean, frames, bins)).toBe(clean);

    const dirty = clean.slice();
    const spike = 3 * bins + 1;
    dirty[spike] = 255;
    const result = repairMagnitude(dirty, frames, bins);
    expect(dirty[spike]).toBe(255);
    expect(result[spike]).toBe(191);
    result[spike] = frame[1]!;
    expect(result).toEqual(clean);
  });

  test("fills one lost column between stable neighbors and leaves silence before an onset intact", () => {
    const frames = 11;
    const levels = new Uint8Array(frames * bins);
    for (let i = 3; i < frames; i++) levels.set(frame, i * bins);
    const clean = levels.slice();
    levels.fill(0, 6 * bins, 7 * bins);

    const repaired = repairMagnitude(levels, frames, bins);
    expect(repaired.subarray(6 * bins, 7 * bins)).toEqual(frame);
    expect(repaired).toEqual(clean);
    expect(levels.subarray(6 * bins, 7 * bins)).toEqual(new Uint8Array(bins));
  });
});

describe("stft conventions", () => {
  test("a frequency step carries the half-window π", () => {
    const sr = 16000;
    const win = 512;
    const hop = 128;
    const { mag, ph, frames, bins } = stft(chirp(sr, sr, 1200, 1200), win, hop);
    let top = 0;
    for (let i = 0; i < mag.length; i++) if (mag[i]! > top) top = mag[i]!;
    let num = 0;
    let den = 0;
    for (let f = 2; f < frames - 2; f++)
      for (let b = 1; b < bins - 1; b++) {
        const i = f * bins + b;
        const wt = Math.min(mag[i]!, mag[i + 1]!);
        if (wt < top * 0.05) continue;
        num += wt * wrap(ph[i + 1]! - ph[i]! + Math.PI) ** 2;
        den += wt;
      }
    const deg = (Math.sqrt(num / den) * 180) / Math.PI;
    expect(deg).toBeLessThan(30);
  });
});

describe("resample", () => {
  test("edges keep their level", () => {
    const sr = 16000;
    const n = sr;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = Math.sin((TWO_PI * 400 * i) / sr);
    const y = resample(x as Samples, sr, 8000);
    const rms = (from: number, to: number) => {
      let s = 0;
      for (let i = from; i < to; i++) s += y[i]! * y[i]!;
      return Math.sqrt(s / (to - from));
    };
    const head = rms(0, 100);
    const mid = rms(Math.floor(y.length / 2) - 50, Math.floor(y.length / 2) + 50);
    expect(head).toBeGreaterThan(mid * 0.7);
  });
});

describe("stft adapter layer", () => {
  test("normalizes ends and the interior for short and irregular overlaps", () => {
    const win = 256;
    const hann = hannOf(mustKernel(), win);
    for (const [hop, frames, samples] of [
      [64, 1, 3], [64, 15, 900], [73, 3, 180], [73, 28, 2047], [1, 5, 8], [256, 5, 980],
    ] as const) {
      const padded = samples + win;
      const cover = new Float64Array(padded);
      for (let frame = 0; frame < frames; frame++) {
        const start = frame * hop;
        for (let i = 0; i < Math.min(win, padded - start); i++)
          cover[start + i] = cover[start + i]! + hann[i]! ** 2;
      }
      const floor = Math.max(...cover) * 0.05;
      const gain = overlapGain(win, hop, frames, padded);
      let difference = 0;
      for (let i = 0; i < padded; i++) {
        const expected = cover[i]! > floor ? 1 / cover[i]! : 0;
        difference = Math.max(difference, Math.abs(gain(i) - expected));
      }
      expect(difference).toBeLessThan(1e-11);
    }
  });

  test("the window function comes from the kernel tables and is the same one", () => {
    const w = hannOf(mustKernel(), 256);
    expect(w.length).toBe(256);
    expect(w[128]).toBeCloseTo(1, 12);
    expect(w[0]).toBeCloseTo(0, 12);
    expect(hannOf(mustKernel(), 512).length).toBe(512);
  });

  test("a work area cannot be used once it is handed back (borrows are accounted for)", () => {
    const core = new Frames(512);
    core.close();
    expect(() => core.data()).toThrow(/returned to the kernel/);
    core.close();
  });

  test("FFT work views are reused and refreshed when Wasm memory grows", () => {
    const core = new Frames(256);
    try {
      const before = core.data();
      before.re[0] = 0.25;
      expect(core.data()).toBe(before);
      mustKernel().kernel.memory.grow(1);
      const after = core.data();
      expect(after.re.buffer).not.toBe(before.re.buffer);
      expect(after.re[0]).toBe(0.25);
      core.analyse(Float32Array.of(1), -128);
      expect(after.re[0]).toBe(1);
    } finally {
      core.close();
    }
  });

  test("a full slot pool reports itself (the pool is 6, so a missed return cannot become a slow path)", () => {
    const held = Array.from({ length: 6 }, () => new Frames(512));
    expect(() => new Frames(512)).toThrow(/session slots exhausted/);
    for (const c of held) c.close();
    new Frames(512).close();
  });
});
