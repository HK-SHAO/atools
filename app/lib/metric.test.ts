import { beforeAll, describe, expect, test } from "vite-plus/test";
import { readWasm } from "../../scripts/moon";
import type { Samples } from "./arrays";
import { attachKernel, loadDsp } from "./dsp";
import { align, barkDistance, compare, envelopeCorr, magnitudes } from "./metric";
import { VOICE } from "./params";
import { encode, synthesise } from "./spectrum";

beforeAll(async () => {
  attachKernel(await loadDsp(readWasm()));
});

const SR = 16000;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  };
}

function voice(seconds = 2, sr = SR): Samples {
  const n = sr * seconds;
  const x = new Float32Array(n);
  const noise = rng(0x1234);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f0 = 180 * Math.pow(2, 0.12 * Math.sin(2 * Math.PI * 2.3 * t));
    let v = 0;
    for (let h = 1; h <= 4; h++) v += (0.9 / h) * Math.sin(2 * Math.PI * f0 * h * t);
    const p = t % 0.42;
    const env = p < 0.42 * 0.72 ? Math.sin((Math.PI / 2) * (p / (0.42 * 0.72))) : 0;
    x[i] = 0.35 * v * env + 0.0004 * noise();
  }
  return x as Samples;
}

describe("perceptual metrics", () => {
  test("identical signals score perfectly", () => {
    const x = voice(1);
    expect(barkDistance(x, x, SR)).toBe(0);
    expect(envelopeCorr(x, x, SR)).toBeCloseTo(1, 12);
  });

  test("degrade monotonically as noise grows", () => {
    const x = voice(1);
    const noise = rng(0xbeef);
    let lastD = -1;
    let lastC = 2;
    for (const level of [0.001, 0.01, 0.05, 0.2]) {
      const y = Float32Array.from(x, v => v + level * noise()) as Samples;
      const d = barkDistance(x, y, SR);
      const c = envelopeCorr(x, y, SR);
      expect(d).toBeGreaterThan(lastD);
      expect(c).toBeLessThan(lastC);
      lastD = d;
      lastC = c;
    }
  });

  test("a wholly silent take stays finite and bounded", () => {
    const x = voice(1);
    const silence = new Float32Array(x.length);
    expect(barkDistance(silence, silence, SR)).toBe(0);
    const d = barkDistance(x, silence, SR);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeLessThan(30);
  });

  test("a silent band with a faint one stays finite", () => {
    const x = voice(1);
    const noise = rng(0x99);
    const y = Float32Array.from(x, v => v + 1e-5 * noise()) as Samples;
    const d = barkDistance(x, y, SR);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeLessThan(30);
  });

  test("envelope correlation survives a global gain change", () => {
    const x = voice(1);
    const y = Float32Array.from(x, v => v * 1e-12);
    expect(envelopeCorr(x, y, SR)).toBeGreaterThan(0.99);
    expect(envelopeCorr(y, y, SR)).toBeGreaterThan(0.99);
    expect(align(y, y, 512).corr).toBeCloseTo(1, 12);
  });

  test("envelope windows stay within the supported plans for unusual sample rates", () => {
    const pcm = voice(0.5);
    expect(envelopeCorr(pcm, pcm, 2000)).toBeCloseTo(1, 12);
    expect(envelopeCorr(pcm, pcm, 96000, 100)).toBeCloseTo(1, 10);
  });

  test("envelope correlation outlives waveform correlation", async () => {
    const sr = 8000;
    const x = voice(3, sr);
    const spec = await encode(x, sr, { ...VOICE, bits: 8, fineness: 2 });
    const y = await synthesise({ ...spec, phaseCues: undefined });
    expect(align(x, y, 2048).corr).toBeLessThan(0.7);
    expect(envelopeCorr(x, y, sr)).toBeGreaterThan(0.9);
  });
});

describe("lag search", () => {
  const scan = (a: Samples, b: Samples, span: number): number => {
    const n = Math.min(a.length, b.length);
    let bv = -2;
    for (let lag = -span; lag <= span; lag++) {
      let sa = 0;
      let sb = 0;
      let sab = 0;
      for (let i = 0; i < n; i++) {
        const j = i + lag;
        if (j < 0 || j >= n) continue;
        sa += a[i]! * a[i]!;
        sb += b[j]! * b[j]!;
        sab += a[i]! * b[j]!;
      }
      const v = sab / Math.sqrt(Math.max(sa * sb, 1e-30));
      if (v > bv) bv = v;
    }
    return bv;
  };

  const shifted = (x: Samples, by: number): Samples => {
    const y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      const j = i + by;
      y[i] = j >= 0 && j < x.length ? x[j]! : 0;
    }
    return y as Samples;
  };

  test("segment energy off a prefix sum peaks at the same place as the point-by-point sum", () => {
    const x = voice(0.5);
    for (const by of [-511, -353, -31, -16, -1, 0, 1, 9, 16, 137, 511]) {
      const y = shifted(x, by);
      expect(Math.abs(align(x, y, 512).corr - scan(x, y, 512))).toBeLessThan(1e-9);
    }
  });

  test("the peak holds at any integer lag", () => {
    const x = voice(0.5);
    for (const by of [-480, -97, -33, 0, 33, 97, 480]) {
      const y = shifted(x, by);
      const result = align(x, y, 512);
      expect(result.corr).toBeGreaterThan(0.999999);
      expect(result.lag).toBe(-by || 0);
    }
  });

  test("ties prefer zero lag and short inverted samples retain their correlation", () => {
    const silence = new Float32Array(8000);
    expect(align(silence, silence, 128).lag).toBe(0);
    const x = new Float32Array([0.25]);
    const y = new Float32Array([-0.25]);
    expect(align(x, y, 12)).toMatchObject({ corr: -1, lag: 0 });
  });

  test("finds either edge of the lag window across FFT blocks", () => {
    const random = rng(0x589b);
    const x = Float32Array.from({ length: 83_015 }, () => random());
    for (const by of [-2048, 2048]) {
      const result = align(x, shifted(x, by), 2048);
      expect(result.corr).toBeCloseTo(1, 14);
      expect(result.snr).toBeGreaterThan(300);
    }
  });
});

test("streamed spectral metrics match padded magnitude matrices", () => {
  const noise = rng(0xbeef);
  for (const [n, m] of [[0, 1], [255, 256], [512, 257], [4093, 8012], [16_384, 16_384]] as const) {
    const ref = Float32Array.from({ length: n }, () => noise());
    const got = Float32Array.from({ length: m }, () => noise() * 0.4);
    const a = magnitudes(ref, 1024, 256);
    const b = magnitudes(got, 1024, 256);
    const count = Math.min(a.length, b.length);
    const energy = a.subarray(0, count).reduce((sum, v) => sum + v ** 2, 0);
    const diff = a.subarray(0, count).reduce((sum, v, i) => sum + (v - b[i]!) ** 2, 0);
    const floor = (xs: Float64Array) =>
      Math.log(Math.max(1e-30, ...xs.subarray(0, count))) - 80 / 8.686;
    const fa = floor(a);
    const fb = floor(b);
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const la = Math.max(Math.log(Math.max(a[i]!, 1e-30)), fa) - fa;
      const lb = Math.max(Math.log(Math.max(b[i]!, 1e-30)), fb) - fb;
      sum += (la - lb) ** 2;
    }
    const actual = compare(ref, got);
    expect(actual.conv).toBeCloseTo(10 * Math.log10(Math.max(diff, 1e-30) / Math.max(energy, 1e-30)), 12);
    expect(actual.lsd).toBeCloseTo(8.686 * Math.sqrt(sum / count), 12);
  }
});
