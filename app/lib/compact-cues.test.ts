import { beforeAll, expect, test } from "vite-plus/test";
import { readWasm } from "../../scripts/moon";
import { predictCues, readCues, writeCues } from "./compact-cues";
import { downloadName } from "./container";
import { attachKernel, loadDsp } from "./dsp";
import { imageToSpectrum, metaFromName, spectrumToPng } from "./image";
import { compare } from "./metric";
import { VOICE } from "./params";
import { encode, synthesise } from "./spectrum";

beforeAll(async () => {
  attachKernel(await loadDsp(readWasm()));
});

test("cue prediction is reversible across phase wrap and missing peaks", () => {
  const data = Uint8Array.of(
    3, 16, 251, 1, 34, 115,
    3, 32, 6, 1, 18, 117,
    3, 0, 14, 0, 0, 0,
    0, 0, 0, 1, 2, 9,
    5, 0, 3, 3, 2, 250,
  );
  expect(predictCues(predictCues(data), true)).toEqual(data);
});

test("cue payload is bound to the spectrum and rejects invalid or overlapping bins", async () => {
  const levels = Uint8Array.of(255, 110, 0, 255, 70, 60, 20, 255, 90);
  const data = Uint8Array.of(1, 0, 255, 5, 0, 51);
  const pack = await writeCues(data, levels, "geometry");
  expect(await readCues(pack, levels, "geometry", 1, levels.length)).toEqual(data);
  expect(await readCues(pack, levels, "changed", 1, levels.length)).toBeUndefined();
  expect(await readCues(pack, levels.slice(1), "geometry", 1, levels.length - 1)).toBeUndefined();
  expect(await readCues(pack, levels, "geometry", 1, 4)).toBeUndefined();
  const overlap = await writeCues(Uint8Array.of(1, 0, 32, 2, 0, 50), levels, "geometry");
  expect(await readCues(overlap, levels, "geometry", 1, levels.length)).toBeUndefined();
});

test("compact PNG cues preserve zero-lag waveform alignment after export and import", async () => {
  const sr = 16_000;
  const pcm = Float32Array.from({ length: sr + 13 }, (_, i) => {
    const t = i / sr;
    return (0.43 * Math.sin(2 * Math.PI * 259.15 * t + 0.63) +
      0.31 * Math.sin(2 * Math.PI * 527.3 * t - 0.55)) * Math.min(1, i / 240, (sr + 12 - i) / 240);
  });
  const spectrum = await encode(pcm, sr, VOICE);
  const png = await spectrumToPng(spectrum);
  const { spec } = await imageToSpectrum(png, "roundtrip.png");
  expect(spec.phaseCues).toEqual(spectrum.phaseCues);
  expect(spec.meta.samples).toBe(pcm.length);
  const baseline = compare(pcm, await synthesise({ ...spec, phaseCues: undefined }), false);
  const normal = await synthesise(spec);
  const fast = compare(pcm, normal, false);
  expect(fast.snr).toBeGreaterThan(baseline.snr + 6);
  expect(fast.corr).toBeGreaterThan(0.9);
  expect(await synthesise(spectrum)).toEqual(normal);
});

test("the Compact download name preserves cutoff and gain when image metadata is stripped", async () => {
  const sr = 16_000;
  const pcm = Float32Array.from({ length: sr + 17 }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 440 * i / sr));
  const { meta } = await encode(pcm, sr, { ...VOICE, fmax: 2750 });
  const name = downloadName("tone.wav", meta).replace(/\.png$/, ".jpg");
  expect(meta.bins).toBeLessThan(meta.win / 2);
  expect(meta.ref).toBeLessThan(0);
  expect(metaFromName(name)).toEqual(meta);
});
