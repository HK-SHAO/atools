import { beforeAll, describe, expect, test } from "vite-plus/test";
import { readWasm } from "../../scripts/moon";
import type { Samples } from "./arrays";
import { attachKernel, loadDsp } from "./dsp";
import { imageToSpectrum, metaFromGeometry, metaFromName, metaToText, recognizeExact, samplePhase, spectrumToPng, textToMeta } from "./image";
import { downloadName } from "./container";
import { spectralDistance } from "./metric";
import { indexedPng, readIndexedRamp } from "./png";
import { RAMP } from "./palette";
import { BANDS, MAX_FRAMES, MAX_PIXELS, MAX_SAMPLES, encode, fitEncode, maxFramesFor, paramsForImage, rowsFor, shapeFor, synthesise } from "./spectrum";
import { OVERLAP, SR_MIN, VOICE, clampEncode, dbSpanOf, hopOf, hzLabel, sourceSr, stepsOf, winOf, type Encode } from "./params";
import { resample, resampledLength, slice } from "./resample";

beforeAll(async () => {
  attachKernel(await loadDsp(readWasm()));
});

function signal(samples: number, sr: number): Samples {
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const t = i / sr;
    out[i] =
      0.32 * Math.sin(2 * Math.PI * 220 * t) +
      0.2 * Math.sin(2 * Math.PI * (900 + 700 * t) * t) +
      0.008 * Math.sin(2 * Math.PI * 6300 * t);
  }
  return out;
}

const snr = (a: Samples, b: Samples): number => {
  let se = 0;
  let sa = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i]! - b[i]!;
    se += d * d;
    sa += a[i]! * a[i]!;
  }
  return 10 * Math.log10(sa / se);
};

const localCorrelation = (a: Samples, b: Samples, sr: number): number => {
  const seg = Math.round(sr * 0.25);
  const n = Math.min(a.length, b.length);
  let total = 0;
  let count = 0;
  for (let s = 0; s + seg <= n; s += seg) {
    let best = -2;
    for (let lag = -400; lag <= 400; lag += 2) {
      let sa = 0;
      let sb = 0;
      let sab = 0;
      for (let i = s; i < s + seg; i++) {
        const j = i + lag;
        if (j < 0 || j >= n) continue;
        sa += a[i]! * a[i]!;
        sb += b[j]! * b[j]!;
        sab += a[i]! * b[j]!;
      }
      if (sa > 0 && sb > 0 && sab / Math.sqrt(sa * sb) > best) best = sab / Math.sqrt(sa * sb);
    }
    total += best;
    count++;
  }
  return count > 0 ? total / count : 0;
};

describe("params", () => {
  test("defaults keep the source rate", () => {
    expect(VOICE).toEqual({
      mode: "compact",
      sr: 0,
      bits: 8,
      fineness: 2,
      fmax: 0,
      start: 0,
      end: 0,
    });
    expect(winOf(VOICE)).toBe(1024);
    expect(hopOf(VOICE)).toBe(256);
    expect(winOf({ ...VOICE, fineness: 3 })).toBe(2048); // top rung of the menu
    expect(winOf({ ...VOICE, fineness: 4 })).toBe(4096); // kernel plan ceiling
    for (const fineness of [0, 1, 2, 3, 4] as const)
      expect(hopOf({ ...VOICE, fineness }) * OVERLAP).toBe(winOf({ ...VOICE, fineness }));
    expect(stepsOf(8)).toBe(255);
    expect(dbSpanOf(8)).toBe(96);
    expect(hzLabel(8000)).toBe("8k");
    expect(hzLabel(7334)).toBe("7.3k");
    expect(sourceSr(48000)).toBe(48000);
    expect(sourceSr(0)).toBe(SR_MIN);
    expect(clampEncode({ ...VOICE, sr: 32000, fmax: 12000 }, 16000)).toEqual({
      ...VOICE,
      sr: 0,
      fmax: 0,
    });
    expect(clampEncode({ ...VOICE, sr: 12000, fmax: 4000 }, 48000).sr).toBe(12000);
  });

  test("bit depth drives the dynamic range", () => {
    for (const bits of [2, 4, 6, 8]) {
      const step = dbSpanOf(bits) / stepsOf(bits);
      expect(step).toBeGreaterThan(0);
      expect(step).toBeLessThan(9);
    }
  });
});

const naiveInline = (x: Samples, from: number, to: number, cutoffHz = 0): Float32Array => {
  const ratio = from / to;
  const out = new Float32Array(Math.max(1, Math.round(x.length / ratio)));
  const nyq = 0.5 * Math.min(1, to / from);
  const limit = cutoffHz > 0 ? Math.min(nyq, cutoffHz / from) : nyq;
  const fc = limit * 0.92;
  const half = Math.min(64, Math.max(3, Math.round(2 / Math.max(fc, 1e-5))));
  for (let j = 0; j < out.length; j++) {
    const center = j * ratio;
    const i0 = Math.floor(center);
    const frac = center - i0;
    let acc = 0;
    let wsum = 0;
    for (let m = 1 - half; m <= half; m++) {
      const d = m - frac;
      const t = d / (half + 0.5);
      const w =
        (d === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * d) / (Math.PI * d)) *
        (0.42 + 0.5 * Math.cos(Math.PI * t) + 0.08 * Math.cos(2 * Math.PI * t));
      const i = i0 + m;
      if (i >= 0 && i < x.length) {
        acc += x[i]! * w;
        wsum += w;
      }
    }
    out[j] = wsum !== 0 ? acc / wsum : 0;
  }
  return out;
};

function expectInline(x: Samples, from: number, to: number, cutoff = 0) {
  const got = resample(x, from, to, cutoff);
  const want = naiveInline(x, from, to, cutoff);
  expect(got.length).toBe(want.length);
  const maxError = got.reduce((max, sample, i) => Math.max(max, Math.abs(sample - want[i]!)), 0);
  expect(maxError, `${from} → ${to} Hz, low-pass ${cutoff} Hz, ${x.length} input samples`).toBeLessThan(1e-8);
}

describe("resample", () => {
  test("keeps length roughly proportional", () => {
    const x = signal(44100, 44100);
    expect(resample(x, 44100, 8000).length).toBeCloseTo(8000, -2);
    expect(resample(x, 44100, 44100).length).toBe(44100);
  });

  test("a tone below the new nyquist survives, one above does not", () => {
    const sr = 44100;
    const n = sr * 1;
    const slow = new Float32Array(n);
    const fast = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      slow[i] = Math.sin(2 * Math.PI * 500 * t);
      fast[i] = Math.sin(2 * Math.PI * 7000 * t);
    }
    const to = 8000;
    const a = resample(slow, sr, to);
    const b = resample(fast, sr, to);
    const rms = (v: Samples) => Math.sqrt(v.reduce((s, x) => s + x * x, 0) / v.length);
    expect(rms(a)).toBeGreaterThan(0.3);
    expect(rms(b)).toBeLessThan(0.02);
  });

  test("lowpass alone keeps the sample rate", () => {
    const sr = 16000;
    const x = signal(sr, sr);
    const y = resample(x, sr, sr, 3000);
    expect(y.length).toBe(sr);
  });

  test("repeating rational phases match the direct resampler", () => {
    const src = signal(44100, 44100 * 2);
    for (const [from, to, cutoff] of [
      [44100, 8000, 0],
      [44100, 16000, 0],
      [44100, 48000, 0],
      [44100, 44100, 3000],
      [48000, 44100, 0],
    ] as [number, number, number][]) {
      expectInline(src, from, to, cutoff);
    }
  });

  test("bounded interpolation matches the direct resampler for coprime rates", () => {
    expectInline(signal(44101 * 2, 44101), 44101, 96000);
    expectInline(signal(95999 * 3, 95999), 95999, 8009);
  });

  test("edge lengths and degenerate rates agree with inline taps", () => {
    const cases: [number, number, number, Samples][] = [
      [44100, 8000, 0, Float32Array.from([0]) as Samples],
      [44100, 8000, 0, Float32Array.from([0, 1]) as Samples],
      [8000, 44100, 0, Float32Array.from([1]) as Samples],
      [22050, 8000, 0, new Float32Array(7) as Samples],
      [44100, 16000, 0, new Float32Array(1001).fill(0.7) as Samples],
      [44100, 8000, 20000, signal(5000, 44100)],
      [44101, 8000, 0, signal(5000, 44101)],
      [32000, 32000, 500, signal(5000, 32000)],
    ];
    for (const [from, to, cutoff, x] of cases) expectInline(x, from, to, cutoff);
  });
});

describe("crop", () => {
  test("slice honours the window", () => {
    const sr = 1000;
    const x = Float32Array.from({ length: sr * 10 }, (_, i) => i);
    expect(slice(x as Samples, sr, 0, 0).length).toBe(sr * 10);
    expect(slice(x as Samples, sr, 2, 3).length).toBe(sr);
    expect(slice(x as Samples, sr, 10, 0)).toHaveLength(0);
    expect(slice(x as Samples, sr, 0.1234, 0.1234)).toHaveLength(0);
  });
});

describe("compact round trip", () => {
  test("one magnitude band with a small separate cue payload", async () => {
    const sr = 8000;
    const pcm = signal(sr * 2, sr);
    const spec = await encode(pcm, sr, VOICE);
    expect(spec.meta.exact).toBe(false);
    expect(spec.phaseCos).toBeNull();
    expect(spec.phaseSin).toBeNull();
    expect(spec.meta.bins).toBe(winOf(VOICE) / 2 + 1);
    expect(spec.levels.length).toBe(spec.meta.frames * spec.meta.bins);
    expect(spec.phaseCues?.length).toBe(spec.meta.frames * 6);
  });

  test("four bits means sixteen distinct levels", async () => {
    const sr = 8000;
    const spec = await encode(signal(sr * 2, sr), sr, { ...VOICE, bits: 4 });
    const seen = new Set<number>();
    for (const v of spec.levels) seen.add(v);
    expect(seen.size).toBeLessThanOrEqual(16);
    expect(seen.size).toBeGreaterThan(4);
  });

  test("voice defaults still sound like the input", async () => {
    const sr = 8000;
    const pcm = resample(signal(sr * 2, 44100), 44100, sr);
    const spec = await encode(pcm, sr, VOICE);
    const back = await synthesise(spec);
    expect(back.length).toBe(pcm.length);
    expect(localCorrelation(pcm, back, sr)).toBeGreaterThan(0.6);
  });

  test("more bits preserve the spectral detail", async () => {
    const sr = 8000;
    const pcm = resample(signal(sr * 2, 44100), 44100, sr);
    const at = async (bits: number) => {
      const out = await synthesise(await encode(pcm, sr, { ...VOICE, bits }));
      return spectralDistance(pcm, out).lsd;
    };
    expect(await at(8)).toBeLessThan(await at(2));
  });

  test("fine quality helps phase-free images and never regresses", async () => {
    const sr = 8000;
    const pcm = resample(signal(sr * 8, 44100), 44100, sr);

    const compactSpec = await encode(pcm, sr, VOICE);
    const fast = localCorrelation(pcm, await synthesise(compactSpec), sr);
    const fine = localCorrelation(
      pcm,
      await synthesise(compactSpec, undefined, undefined, "fine"),
      sr,
    );
    expect(fine).toBeGreaterThanOrEqual(fast * 0.98);
  });

});

describe("precision PNG", () => {
  test("keeps timing, amplitude and phase through a single spectrogram plane", async () => {
    const sr = 44100;
    for (const fineness of [0, 1, 2, 3, 4] as const) {
      const n = 1403 + fineness;
      const pcm = Float32Array.from({ length: n }, (_, i) => 0.61 + 0.24 * Math.sin(0.113 * i));
      const spec = await encode(pcm, sr, { ...VOICE, mode: "exact", fineness });
      const file = await spectrumToPng(spec);
      const header = new Uint8Array(await file.slice(0, 33).arrayBuffer());
      expect(header[24]).toBe(16);
      expect(header[25]).toBe(2);
      const name = downloadName("test.wav", spec.meta);
      expect(metaFromName(name)).toEqual(spec.meta);
      const { mode, spec: saved } = await imageToSpectrum(file, name);
      expect(mode).toBe("exact");
      expect(saved.precision).toEqual(spec.precision);
      expect(saved.levels).toEqual(spec.levels);

      const restored = await synthesise(saved);
      expect(restored).toHaveLength(n);
      expect(snr(pcm, restored)).toBeGreaterThan(75);
      expect(await synthesise(saved, undefined, undefined, "fine")).toEqual(restored);
    }
  });

  test("restores signed single samples and silence", async () => {
    for (const input of [0, -0.4, 0.4]) {
      const pcm = Float32Array.of(input);
      const spec = await encode(pcm, 8000, { ...VOICE, mode: "exact" });
      const [restored] = await synthesise(spec);
      if (!input) expect(restored).toBe(0);
      else expect(restored).toBeCloseTo(input, 4);
    }
  });

  test("exact encodes always fill the whole upper half", async () => {
    const sr = 44100;
    const pcm = signal(sr, sr);
    for (const fineness of [0, 1, 2, 3, 4] as const) {
      const spec = await encode(pcm, sr, { ...VOICE, mode: "exact", sr, fineness });
      expect([fineness, spec.meta.bins]).toEqual([fineness, spec.meta.win / 2 + 1]);
      expect([fineness, rowsFor(spec.meta.win, sr, 0)]).toEqual([fineness, spec.meta.win / 2 + 1]);
    }
  });

  test("filenames without _B are rejected", () => {
    expect(metaFromName("x_SR44100_N1024_H256_F172_L44100.jpg")).toBeNull();
  });
});

describe("shape", () => {
  test("frequency ceiling crops rows", () => {
    expect(rowsFor(256, 8000, 0)).toBe(129);
    expect(rowsFor(256, 8000, 2000)).toBeLessThan(129);
    expect(rowsFor(256, 8000, 9999)).toBe(129);
  });

  test("refuses oversized requests", () => {
    expect(() => shapeFor(VOICE, 8000, 8000 * 1200)).toThrow();
    expect(() => shapeFor({ ...VOICE, fineness: 2 }, 44100, 44100 * 600)).toThrow();
  });

  test("the duration ceiling sits exactly on the tighter of the two walls", () => {
    for (const sr of [8000, 16000, 24000, 32000])
      for (const fineness of [0, 1, 2, 3, 4] as const) {
        const e: Encode = { ...VOICE, fineness, sr };
        const hop = hopOf(e);
        const bins = rowsFor(winOf(e), sr, 0);
        const cap = maxFramesFor(bins, 1);
        expect(shapeFor(e, sr, (cap - 1) * hop).frames).toBe(cap);
        expect(() => shapeFor(e, sr, cap * hop)).toThrow();
        expect(cap).toBeLessThanOrEqual(MAX_FRAMES);
        expect(cap === MAX_FRAMES || cap * bins > MAX_PIXELS * 0.99).toBe(true);
      }
  });

  test("the small window hits the column wall, the long ones the pixel budget", () => {
    const framesOf = (fineness: 0 | 1 | 2 | 3 | 4): number =>
      maxFramesFor(rowsFor(winOf({ ...VOICE, fineness }), 8000, 0), 1);
    expect(framesOf(0)).toBe(MAX_FRAMES);
    expect(framesOf(2)).toBeLessThan(MAX_FRAMES);
    expect(framesOf(3)).toBeLessThan(framesOf(2)); // the longer the window, the sooner the column wall arrives
    expect(framesOf(4)).toBeLessThan(framesOf(3));
  });

  test("a 166 s file fits 32k now that both the budget and the frame count are honest", () => {
    const srcSr = 48000;
    const srcSamples = 7_972_864;
    for (const sr of [16000, 24000, 32000]) {
      const fit = fitEncode({ ...VOICE, sr }, srcSr, srcSamples);
      expect(fit.enc.sr).toBe(sr);
      expect(fit.note).toBeNull();
    }
    const want: Encode = { ...VOICE, sr: 32000 };
    const n = resampledLength(srcSamples, srcSr, 32000);
    const shape = shapeFor(want, 32000, n);
    expect(shape.frames * shape.bins).toBeLessThanOrEqual(MAX_PIXELS);
    expect(shape.frames).toBeLessThanOrEqual(MAX_FRAMES);
  });

  test("a request that exactly fits is never degraded", () => {
    for (const fineness of [0, 1, 2, 3, 4] as const) {
      const e: Encode = { ...VOICE, fineness };
      const cap = maxFramesFor(rowsFor(winOf(e), 8000, 0), 1);
      const n = (cap - 1) * hopOf(e);
      expect(shapeFor(e, 8000, n)).toBeTruthy();
      const fit = fitEncode(e, 8000, n);
      expect(fit.note).toBeNull();
      expect(fit.enc).toEqual(e);
    }
  });

  test("fitEncode downsamples long audio instead of refusing it", () => {
    const samples = 44100 * 264;
    expect(() => shapeFor(VOICE, 8000, Math.ceil((samples * 8000) / 44100))).not.toThrow();

    const want = { ...VOICE, sr: 44100 };
    expect(() => shapeFor(want, 44100, samples)).toThrow();

    const fit = fitEncode(want, 44100, samples);
    expect(fit.note).not.toBeNull();
    expect(fit.enc.sr).toBeGreaterThanOrEqual(44100 / 2);
    expect(fit.enc.sr).toBeLessThan(44100);
    const n = resampledLength(samples, 44100, fit.enc.sr);
    expect(() => shapeFor(fit.enc, fit.enc.sr, n)).not.toThrow();
    expect(() => shapeFor(want, fit.enc.sr + 1, resampledLength(samples, 44100, fit.enc.sr + 1))).toThrow();

    const short = fitEncode(want, 44100, 44100 * 30);
    expect(short.enc).toEqual(want);
    expect(short.note).toBeNull();
    expect(fitEncode(VOICE, 44100, 44100 * 30).enc.sr).toBe(0);

    const huge = fitEncode(VOICE, 44100, 44100 * 3600);
    expect(huge.enc.sr).toBe(Math.ceil(44100 / 2));
    expect(huge.enc.sr).toBeGreaterThanOrEqual(44100 / 2);
    const kept = huge.enc.end - huge.enc.start;
    expect(kept).toBeGreaterThan(300);
    expect(() => shapeFor(huge.enc, huge.enc.sr, kept * huge.enc.sr)).not.toThrow();

    const asked = fitEncode({ ...VOICE, sr: 8000 }, 44100, 44100 * 3600);
    expect(asked.enc.sr).toBe(8000);

    const hi = fitEncode(VOICE, 96000, 96000 * 200);
    expect(hi.enc.sr).toBe(48000);
    expect(hi.note).not.toBeNull();

    expect(() => fitEncode(VOICE, 0, 0)).not.toThrow();
    expect(() => fitEncode(VOICE, Number.NaN, -1)).not.toThrow();
  });

  test("fitEncode resolves pixel-bound exact audio instead of dead-ending", () => {
    const e: Encode = { ...VOICE, mode: "exact", sr: 8000, fineness: 2 };
    const samples = 8000 * 500;
    const fit = fitEncode(e, 8000, samples);
    expect(fit.note).not.toBeNull();
    const sr = fit.enc.sr > 0 ? fit.enc.sr : 8000;
    const secs = fit.enc.end > fit.enc.start ? fit.enc.end - fit.enc.start : samples / 8000;
    const tuned = shapeFor(fit.enc, sr, Math.ceil(secs * sr));
    expect(tuned.frames).toBeLessThanOrEqual(MAX_FRAMES);
    expect(tuned.frames * tuned.bins * BANDS).toBeLessThanOrEqual(MAX_PIXELS);
  });

  test("chooses the highest rate when the bandwidth cut changes the pixel budget", () => {
    const sourceRate = 96_000;
    const samples = 15_058_823;
    const enc = { ...VOICE, sr: 51_000, fmax: 25_499, fineness: 1 } as const;
    const fit = fitEncode(enc, sourceRate, samples);
    expect(fit.enc).toEqual({ ...enc, sr: 50_999 });
    expect(() => shapeFor(fit.enc, fit.enc.sr, resampledLength(samples, sourceRate, fit.enc.sr))).not.toThrow();
    expect(() => shapeFor(enc, enc.sr, resampledLength(samples, sourceRate, enc.sr))).toThrow();
  });

  test("budget holds for sane lengths", () => {
    for (const seconds of [0.2, 1, 5, 30]) {
      const s = shapeFor(VOICE, 8000, 8000 * seconds);
      expect(s.frames).toBeLessThanOrEqual(MAX_FRAMES);
      expect(s.frames * s.bins).toBeLessThanOrEqual(MAX_PIXELS);
    }
  });

  test("a frequency ceiling may sit anywhere below Nyquist", () => {
    const sr = 48000;
    const win = 1024;
    expect(rowsFor(win, sr, 0)).toBe(win / 2 + 1);
    expect(rowsFor(win, sr, sr / 2)).toBe(win / 2 + 1);
    expect(rowsFor(win, sr, 3500)).toBeGreaterThanOrEqual(8);
    expect(rowsFor(win, sr, 3500)).toBeLessThan(rowsFor(win, sr, 0));
    expect(rowsFor(win, sr, 7 * (sr / win))).toBe(8);
  });
});

describe("metadata", () => {
  const meta = {
    sr: 8000,
    win: 256,
    hop: 128,
    frames: 300,
    bins: 129,
    samples: 38400,
    bits: 4,
    ref: -6.5,
    exact: false,
  };

  test("survives a text round trip", () => {
    const back = textToMeta(metaToText(meta));
    expect(back).toEqual(meta);
  });

  test("rejects pre-contract and junk versions", () => {
    expect(textToMeta(JSON.stringify([2, meta.sr, meta.win, meta.hop, meta.frames, meta.bins, meta.samples, meta.bits, meta.ref, 0]))).toBeNull();
    expect(textToMeta("[2,1,2,3]")).toBeNull();
    expect(textToMeta("[3,0,256,128,1,129,1,4,0,0]")).toBeNull();
    expect(textToMeta(JSON.stringify([99, meta.sr, meta.win, meta.hop, meta.frames, meta.bins, meta.samples, meta.bits, meta.ref, 0]))).toBeNull();
  });

  test("the filename carries the same numbers", () => {
    const name = `voice_SR${meta.sr}_N${meta.win}_H${meta.hop}_F${meta.frames}_L${meta.samples}_B${meta.bits}.png`;
    const back = metaFromName(name);
    expect(back?.sr).toBe(meta.sr);
    expect(back?.win).toBe(meta.win);
    expect(back?.bits).toBe(meta.bits);
    expect(back?.exact).toBe(false);
  });

  test("rejects tampered metas with fractional fields", () => {
    const bad = JSON.parse(metaToText(meta)) as number[];
    bad[4] = 300.5;
    expect(textToMeta(JSON.stringify(bad))).toBeNull();
  });

  test("rejects sample counts that can exceed the declared frame workspace", () => {
    const max = (meta.frames - 1) * meta.hop + meta.win;
    expect(textToMeta(metaToText({ ...meta, samples: max }))).not.toBeNull();
    expect(textToMeta(metaToText({ ...meta, samples: max + 1 }))).toBeNull();
    expect(metaFromName(`x_SR8000_N256_H128_F300_L${max + 1}_B4.png`)).toBeNull();
    expect(metaFromName("x_SR8000_N256_H128_F300_L500000000_B4.png")).toBeNull();

    const hostile = {
      ...meta,
      win: 4096,
      hop: 4096,
      frames: 65_535,
      bins: 2,
      samples: MAX_SAMPLES + 1,
    };
    expect(hostile.samples).toBeLessThan((hostile.frames - 1) * hostile.hop + hostile.win);
    expect(textToMeta(metaToText(hostile))).toBeNull();
  });

  test("rejects deterministic hostile metadata without throwing", () => {
    let seed = 0x6d2b79f5;
    for (let i = 0; i < 500; i++) {
      seed = (Math.imul(seed ^ (seed >>> 15), 1 | seed) + i) | 0;
      const fields = Array.from({ length: 9 }, (_, k) => ((seed >>> (k % 16)) * (k + 1)) | 0);
      expect(() => textToMeta(JSON.stringify([4, ...fields]))).not.toThrow();
    }
  });

  test("both entries reject the same out-of-range fields", () => {
    const name = (sr: number, win: number, bits: number, frames: number): string =>
      `x_SR${sr}_N${win}_H128_F${frames}_L38400_B${bits}.png`;
    const text = (sr: number, win: number, bits: number, frames: number): string =>
      JSON.stringify([4, sr, win, 128, frames, 129, 38400, bits, 0, 0]);

    for (const [sr, win, bits, frames] of [
      [0, 512, 8, 300],
      [8000, 8, 8, 300],
      [8000, 8192, 8, 300],
      [8000, 512, 16, 300],
      [8000, 512, 3, 300],
      [8000, 512, 8, 0],
      [8000, 512, 8, 999_999],
      [8000, 512, -2, 300],
    ]) {
      expect(metaFromName(name(sr!, win!, bits!, frames!))).toBeNull();
      expect(textToMeta(text(sr!, win!, bits!, frames!))).toBeNull();
    }
  });

  test("accepts what the app actually writes", () => {
    for (const bits of [0, 2, 4, 8]) {
      const m = { ...meta, bits };
      expect(textToMeta(metaToText(m))?.bits).toBe(bits);
      expect(metaFromName(`x_SR8000_N512_H128_F300_L38400_B${bits}.png`)?.bits).toBe(bits);
    }
  });
});

describe("recognizes two-plane phase images", () => {
  function twoPlanes() {
    const width = 48;
    const rows = 129;
    const pixels = new Uint8ClampedArray(width * rows * 8);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4;
        const level = (x * 7 + y * 3) & 255;
        pixels.set(RAMP.subarray(level * 3, level * 3 + 3), p);
        pixels[p + 3] = 255;
        pixels.set([x % 2 ? 0 : 255, 128, 0, 255], p + rows * width * 4);
      }
    }
    return { pixels, width, rows };
  }

  test("identifies the phase plane independently of file metadata", () => {
    const { pixels, width, rows } = twoPlanes();
    expect(recognizeExact(pixels, width, rows * 2)).toBe(true);
  });

  test("black images and doodles are not mistaken for exact", () => {
    const img = new Uint8ClampedArray(64 * 32 * 4) as unknown as import("./arrays").Pixels;
    for (let i = 0; i < img.length; i += 4) img[i + 3] = 255;
    expect(recognizeExact(img, 64, 32)).toBe(false);

    for (let x = 8; x < 40; x++)
      for (let y = 6; y < 26; y++) {
        const p = (y * 64 + x) * 4;
        img[p] = 220;
        img[p + 1] = 180;
        img[p + 2] = 60;
      }
    expect(recognizeExact(img, 64, 32)).toBe(false);
  });

  test("downsampling incompatible adjacent phases lowers confidence", () => {
    const { pixels, width, rows } = twoPlanes();
    expect(samplePhase(pixels, width, rows, rows, width, rows).reliability).toBeGreaterThan(0.99);
    expect(samplePhase(pixels, width, rows, rows, width / 2, rows).reliability).toBeLessThan(0.01);
  });

  test("geometry meta keeps win/bins consistent", () => {
    const m = metaFromGeometry(620, 257, true, 0);
    expect(m.win).toBe(512);
    expect(m.bins).toBeLessThanOrEqual(m.win / 2 + 1);
    expect(m.hop).toBe(m.win / OVERLAP);
    expect(m.sr).toBe(8000);
    const big = metaFromGeometry(620, 3000, true, 0);
    expect(big.win).toBe(4096);
    expect(big.bins).toBeLessThanOrEqual(2049);
  });

  test("readIndexedRamp recognizes our compact palette and rejects others", async () => {
    const w = 12;
    const h = 5;
    const indices = Uint8Array.from({ length: w * h }, (_, i) => (i * 37) & 255);
    const steps = 255;
    const palette = new Uint8Array(256 * 3);
    for (let q = 0; q < 256; q++) {
      const c = Math.min(255, Math.round((Math.min(q, steps) * 255) / steps)) * 3;
      palette[q * 3] = RAMP[c]!;
      palette[q * 3 + 1] = RAMP[c + 1]!;
      palette[q * 3 + 2] = RAMP[c + 2]!;
    }
    const bytes = await indexedPng(indices, w, h, 8, palette, "ignored");
    const hit = await readIndexedRamp(bytes);
    expect(hit).not.toBeNull();
    expect(hit!.width).toBe(w);
    expect(hit!.height).toBe(h);
    expect(hit!.levels[0]).toBe(Math.round((indices[0]! * 255) / steps));

    const gray = new Uint8Array(256 * 3);
    for (let q = 0; q < 256; q++) gray[q * 3] = gray[q * 3 + 1] = gray[q * 3 + 2] = q;
    const alien = await readIndexedRamp(await indexedPng(indices, w, h, 8, gray, "x"));
    expect(alien).toBeNull();
  });
});

describe("image params", () => {
  test("window covers the requested rows", () => {
    for (const rows of [2, 57, 300, 513, 2049]) {
      const p = paramsForImage(120, rows, 44100, 8, 0, false);
      expect(p.bins).toBeLessThanOrEqual(p.win / 2 + 1);
      expect(p.win).toBeGreaterThanOrEqual(256);
    }
  });
});

describe("level bytes", () => {
  test("levels are bytes at every bit depth and synthesis stays finite", async () => {
    const sr = 8000;
    const pcm = signal(sr * 2, sr);
    for (const bits of [2, 4, 8]) {
      const spec = await encode(pcm, sr, { ...VOICE, bits });
      expect(spec.levels).toBeInstanceOf(Uint8Array);
      for (const v of spec.levels) expect(v).toBeLessThanOrEqual(255);
      const y = await synthesise(spec);
      expect(y.every(Number.isFinite)).toBe(true);
    }
  });
});

describe("compact reconstruction boundaries", () => {
  const sr = 8000;

  test("round-trips silence at each bit depth without introducing a noise floor", async () => {
    for (const bits of [2, 4, 8]) {
      const spec = await encode(new Float32Array(sr), sr, { ...VOICE, bits });
      const out = await synthesise(spec);
      expect(out.length).toBe(sr);
      expect(out.every(v => v === 0)).toBe(true);
    }
  });

  test("keeps the only sample of a short impulse audible", async () => {
    const spec = await encode(Float32Array.of(0.5), sr, { ...VOICE, fineness: 0 });
    const out = await synthesise(spec);
    expect(out.length).toBe(1);
    expect(Math.abs(out[0]!)).toBeGreaterThan(0.1);
  });

  test("refines shallow quantization without runaway amplitudes or backwards progress", async () => {
    const pcm = Float32Array.from({ length: 3200 }, (_, i) => {
      const t = i / sr;
      return 0.3 * (0.6 + 0.4 * Math.sin(Math.PI * t)) *
        (Math.sin(2 * Math.PI * 261.6 * t) + 0.8 * Math.sin(2 * Math.PI * 329.6 * t) +
          0.6 * Math.sin(2 * Math.PI * 392 * t)) * Math.exp(-1.5 * t);
    });
    const spec = await encode(pcm, sr, { ...VOICE, bits: 2, fineness: 0 });
    const progress: number[] = [];
    const out = await synthesise(spec, undefined, p => progress.push(p), "fine");
    expect(out.length).toBe(pcm.length);
    expect(out.every(Number.isFinite)).toBe(true);
    expect(out.some(v => Math.abs(v) > 0.1)).toBe(true);
    expect(progress).toEqual(progress.toSorted((a, b) => a - b));
    expect(progress.at(-1)).toBe(1);
  });
});

describe("image footprint", () => {
  const SAMPLES = 8000 * 10;

  test("image area is set by the overlap factor, not the window", () => {
    const px = ([0, 1, 2, 3, 4] as const).map(f => {
      const s = shapeFor({ ...VOICE, fineness: f }, 8000, SAMPLES);
      return s.frames * s.bins;
    });
    for (const p of px) expect(p).toBeLessThanOrEqual(SAMPLES * (OVERLAP / 2) * 1.02);
    expect(Math.max(...px) / Math.min(...px)).toBeLessThan(1.05);
  });

  test("preserve phase reserves twice the per-cell storage budget", () => {
    const c = shapeFor(VOICE, 8000, SAMPLES);
    const r = shapeFor({ ...VOICE, mode: "exact" }, 8000, SAMPLES);
    expect(r.frames * r.bins * BANDS).toBe(BANDS * (c.frames * c.bins));
  });
});

describe("how it yields", () => {
  test("cancels an in-flight refinement and can restore the spectrum again", async () => {
    const sr = 8000;
    const spec = await encode(signal(sr, sr), sr, { ...VOICE, fineness: 0 });
    let alive = true;
    const pending = synthesise(spec, () => alive, progress => {
      if (progress > 0.55) alive = false;
    }, "fine");
    await expect(pending).rejects.toMatchObject({ name: "Aborted" });
    const pcm = await synthesise(spec);
    expect(pcm.length).toBe(sr);
    expect(pcm.every(Number.isFinite)).toBe(true);
  });

  test("yields through a message channel, not a timer the browser clamps to 4 ms", async () => {
    const sr = 8000;
    const spec = await encode(signal(sr * 4, sr), sr, VOICE);

    const real = globalThis.setTimeout;
    let timers = 0;
    globalThis.setTimeout = ((...args: Parameters<typeof real>) => {
      timers += 1;
      return real(...args);
    }) as typeof real;

    let yields = 0;
    try {
      await synthesise(spec, undefined, () => {
        yields += 1;
      });
    } finally {
      globalThis.setTimeout = real;
    }

    expect(yields).toBeGreaterThan(0);
    expect(timers).toBe(0);
  });
});
