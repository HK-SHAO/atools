import { beforeAll, expect, test } from "vite-plus/test";
import { readWasm } from "../../scripts/moon.ts";
import { attachKernel, loadDsp, mustKernel, openSlot } from "./dsp.ts";
import { compare } from "./metric.ts";
import { VOICE } from "./params.ts";
import { repairPrecision } from "./precision-repair.ts";
import { encode, synthesise, type Spectrum } from "./spectrum.ts";

const SR = 16_000;

beforeAll(async () => {
  attachKernel(await loadDsp(readWasm()));
});

function damaged(spec: Spectrum, from: number, to: number, firstBin: number, lastBin: number) {
  const { frames, bins } = spec.meta;
  const { low, angle } = spec.precision!;
  const invalidLow = low.slice();
  const invalidAngle = angle.slice();
  const valid = new Uint8Array(Math.ceil(frames * bins / 8)).fill(0xff);
  for (let f = from; f < to; f++) {
    for (let b = firstBin; b < lastBin; b++) {
      const i = f * bins + b;
      valid[i >>> 3] = valid[i >>> 3]! & ~(1 << (i & 7));
      invalidLow[i] = 0xff;
      invalidAngle[i] = 0xffff;
    }
  }
  return { low: invalidLow, angle: invalidAngle, valid };
}

test("continues stable phase across a damaged tile while leaving the verified waveform outside it alone", async () => {
  const pcm = Float32Array.from({ length: SR }, (_, i) =>
    0.4 * Math.sin(2 * Math.PI * 441 * i / SR) + 0.2 * Math.sin(2 * Math.PI * 2312 * i / SR + 0.4));
  const spec = await encode(pcm, SR, { ...VOICE, mode: "exact", fineness: 1 });
  const original = await synthesise(spec);
  const { hop, win } = spec.meta;
  const precision = damaged(spec, 24, 88, 0, 64);
  const restored = await synthesise({ ...spec, precision }, undefined, undefined, "fine");
  const start = 24 * hop - win / 2;
  const end = 87 * hop + win / 2;
  expect(compare(pcm, restored, false).snr).toBeGreaterThan(26);
  expect(restored.subarray(0, start)).toEqual(original.subarray(0, start));
  expect(restored.subarray(end)).toEqual(original.subarray(end));
});

test("restores energy in an unanchored leading gap while preserving the verified waveform", async () => {
  const pcm = Float32Array.from({ length: SR }, (_, i) => {
    const t = i / SR;
    return 0.6 * Math.sin(2 * Math.PI * t * (250 + 150 * t));
  });
  const spec = await encode(pcm, SR, { ...VOICE, mode: "exact", fineness: 1 });
  const original = await synthesise(spec);
  const { bins, hop, win } = spec.meta;
  const lost = 40;
  const end = (lost - 1) * hop + win / 2;
  const precision = damaged(spec, 0, lost, 0, bins);
  const rms = (signal: Float32Array) =>
    Math.sqrt(signal.subarray(300, 2500).reduce((sum, value) => sum + value * value, 0) / 2200);

  for (const [quality, minimum] of [["fast", 0.7], ["fine", 0.9]] as const) {
    const restored = await synthesise({ ...spec, precision }, undefined, undefined, quality);
    expect(rms(restored) / rms(original)).toBeGreaterThan(minimum);
    expect(restored.subarray(end)).toEqual(original.subarray(end));
  }
});

test("keeps invalid zero-level coefficients silent and releases the FFT slot after cancellation", async () => {
  const silent = await encode(new Float32Array(4000), SR, { ...VOICE, mode: "exact" });
  const missing = damaged(silent, 1, 3, 2, 9);
  expect((await repairPrecision(silent, missing, 3)).every(x => x === 0)).toBe(true);

  const pcm = Float32Array.from({ length: SR }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 457 * i / SR));
  const spec = await encode(pcm, SR, { ...VOICE, mode: "exact", fineness: 1 });
  const precision = damaged(spec, 5, 50, 1, 52);
  const stop = new Error("cancelled");
  await expect(repairPrecision(spec, precision, 1, progress => {
    if (progress >= 0.4) throw stop;
  })).rejects.toBe(stop);
  const slots = Array.from({ length: 6 }, () => openSlot(mustKernel(), 256));
  for (const slot of slots) slot.close();
});

test("repairs a region longer than its scratch block without changing the preceding waveform", async () => {
  const pcm = Float32Array.from({ length: 278_000 }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 447 * i / SR + 0.3));
  const spec = await encode(pcm, SR, { ...VOICE, mode: "exact", fineness: 1 });
  const precision = damaged(spec, 20, 2110, 0, 64);
  const updates: number[] = [];
  const repaired = await repairPrecision(spec, precision, 3, progress => { updates.push(progress); });
  const start = 20 * spec.meta.hop - spec.meta.win / 2;
  const exact = await synthesise(spec);
  expect(repaired.subarray(0, start)).toEqual(exact.subarray(0, start));
  expect(compare(pcm, repaired, false).snr).toBeGreaterThan(30);
  expect(updates.at(0)).toBe(0);
  expect(updates.at(-1)).toBe(1);
  expect(updates.every((value, i) => i === 0 || value >= updates[i - 1]!)).toBe(true);
});
