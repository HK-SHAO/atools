import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { readWasm } from "../../scripts/moon";
import type { Samples } from "./arrays";
import { attachKernel, loadDsp } from "./dsp";
import { audit, evaluateRow, sameSpectrum } from "./audit";
import { spectrumToPng } from "./image";
import { align } from "./metric";
import { VOICE } from "./params";
import { resample } from "./resample";
import { encode, synthesise } from "./spectrum";

beforeAll(async () => {
  attachKernel(await loadDsp(readWasm()));
});

const SR = 8000;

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

describe("sameSpectrum", () => {
  test("agrees on a match and rejects field by field", async () => {
    const pcm = resample(signal(SR * 2, 44100), 44100, SR);
    const spec = await encode(pcm, SR, VOICE);
    expect(sameSpectrum(spec, spec)).toBe(true);

    const levels = spec.levels.slice();
    levels[spec.meta.frames >> 1] = (levels[spec.meta.frames >> 1]! + 7) & 255;
    expect(sameSpectrum(spec, { ...spec, levels })).toBe(false);

    const shifted = { ...spec, meta: { ...spec.meta, frames: spec.meta.frames - 1 } };
    expect(sameSpectrum(spec, shifted)).toBe(false);

    expect(sameSpectrum(spec, { ...spec, phaseCos: new Uint8Array(4) })).toBe(false);
  });
});

describe("PNG quality comparison", () => {
  test("reuse requires all encoded coefficients to match", async () => {
    const pcm = signal(SR + 1, SR);
    const spec = await encode(pcm, SR, { ...VOICE, mode: "exact" });
    const cached = await synthesise(spec);
    const reused = await evaluateRow(pcm, spec, spec, cached);
    const fresh = await evaluateRow(pcm, spec, spec, null);
    expect(reused).toEqual(fresh);
    expect(reused.identical).toBe(true);
    expect(reused.snr).toBeGreaterThan(75);

    const low = spec.precision!.low.slice();
    low[0] = low[0]! ^ 127;
    const changed = { ...spec, precision: { ...spec.precision!, low } };
    const zero = new Float32Array(pcm.length);
    expect((await evaluateRow(pcm, spec, spec, zero)).corr).toBe(0);
    const recalculated = await evaluateRow(pcm, spec, changed, zero);
    expect(recalculated.identical).toBe(false);
    expect(recalculated.corr).toBeGreaterThan(0.99);
  });

  test("compact checks report spectral error only", async () => {
    const pcm = signal(SR, SR);
    const spec = await encode(pcm, SR, VOICE);
    const row = await evaluateRow(pcm, spec, spec, null);
    expect(row.snr).toBeNull();
    expect(row.corr).toBeNull();
    expect(row.lsd).toBeGreaterThanOrEqual(0);
  });

  test("reports a reconstruction delay in the waveform score", async () => {
    const pcm = signal(SR, SR);
    const late = new Float32Array(pcm.length);
    late.set(pcm.subarray(0, pcm.length - 113), 113);
    const settings = { ...VOICE, mode: "exact" } as const;
    const spec = await encode(pcm, SR, settings);
    const back = await encode(late, SR, settings);
    expect(align(pcm, await synthesise(back), 512).corr).toBeGreaterThan(0.99);
    const row = await evaluateRow(pcm, spec, back, null);
    expect(row.identical).toBe(false);
    expect(row.corr).toBeLessThan(0.9);
  });

  test("a native recoding failure leaves the original verification available", async () => {
    const pcm = signal(SR, SR);
    const spec = await encode(pcm, SR, { ...VOICE, mode: "exact" });
    const png = await spectrumToPng(spec);
    const bitmap = vi.fn().mockRejectedValue(new Error("Canvas image exceeds native dimensions"));
    vi.stubGlobal("createImageBitmap", bitmap);
    vi.stubGlobal("OffscreenCanvas", class {});
    try {
      const rows = await audit(pcm, spec, png, "wide");
      expect(bitmap).toHaveBeenCalledTimes(2);
      expect(rows).toMatchObject([{ kind: "original", identical: true }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("an unreadable recoded variant leaves the original verification available", async () => {
    const pcm = signal(SR, SR);
    const spec = await encode(pcm, SR, VOICE);
    const png = await spectrumToPng(spec);
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", async () => ({ width: 320, height: 513, close }));
    vi.stubGlobal("OffscreenCanvas", class {
      getContext() {
        return { drawImage() {} };
      }
      async convertToBlob({ type }: { type: string }) {
        return new Blob([], { type });
      }
    });
    try {
      await expect(audit(pcm, spec, png, "unreadable")).resolves.toMatchObject([{ kind: "original", identical: true }]);
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
