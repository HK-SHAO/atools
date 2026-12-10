import { createHash } from "node:crypto";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { readWasm } from "../../scripts/moon";
import { sameSpectrum } from "./audit";
import { sniff } from "./container";
import { imageLayout, imageToSpectrum, recognizeExact, metaToText, sampleLevels, samplePhase, spectrumToPng } from "./image";
import type { Pixels } from "./arrays";
import { startKernel } from "./dsp";
import { exportId } from "./export-id";
import { signatureTicketOffset } from "./export-signature";
import { t } from "./i18n";
import { RAMP } from "./palette";
import { VOICE } from "./params";
import { indexedPng, inspectPng, readIndexedRamp, readMeta, readRgb16, rgbaPng, rgb16Png } from "./png";
import { encode, synthesise, type Meta, type Spectrum } from "./spectrum";
import { stubRows } from "./stub";

const ftyp = (major: string) => {
  const b = new Uint8Array(16);
  b.set([0x66, 0x74, 0x79, 0x70], 4);
  b.set([major.charCodeAt(0), major.charCodeAt(1), major.charCodeAt(2), major.charCodeAt(3)], 8);
  return b;
};

function corruptTextCrc(bytes: Uint8Array<ArrayBuffer>, keyword: string): void {
  const marker = Buffer.from(bytes).indexOf(`${keyword}\0`);
  expect(marker).toBeGreaterThan(8);
  const crc = marker + new DataView(bytes.buffer).getUint32(marker - 8);
  bytes[crc] = bytes[crc]! ^ 1;
}

describe("sniff", () => {
  test("recognises the supported image formats from their signatures", () => {
    expect(sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("png");
    expect(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0x00]))).toBe("jpeg");
    const webp = new Uint8Array(16);
    webp.set([0x52, 0x49, 0x46, 0x46], 0);
    webp.set([0x57, 0x45, 0x42, 0x50], 8);
    expect(sniff(webp)).toBe("webp");
  });

  test("m4a / mp4 / mov are not mistaken for images", () => {
    expect(sniff(ftyp("M4A "))).toBe("?");
    expect(sniff(ftyp("isom"))).toBe("?");
    expect(sniff(ftyp("mp42"))).toBe("?");
    expect(sniff(ftyp("qt  "))).toBe("?");
  });

  test("wholly unrecognised bytes come back unknown", () => {
    expect(sniff(new Uint8Array([0, 1, 2, 3, 4, 5]))).toBe("?");
  });
});

describe("image import limits", () => {
  test("rejects an unsupported or incomplete image before calling the native decoder", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    try {
      await expect(imageToSpectrum(new Blob(["GIF89a"]), "unsupported.gif"))
        .rejects.toThrow(t("errImageType"));
      const incomplete = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);
      await expect(imageToSpectrum(new Blob([incomplete]), "incomplete.jpg"))
        .rejects.toThrow(t("errImageDecode"));
      expect(decode).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("rejects a JPEG over the pixel budget using only its dimensions", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    try {
      const jpeg = Uint8Array.of(
        0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0x13, 0x88, 0x17, 0x70, 1, 1, 0x11, 0,
      );
      await expect(imageToSpectrum(new Blob([jpeg]), "large.jpg"))
        .rejects.toThrow(t("errImageDimensions"));
      expect(decode).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("recognizeExact (reversible image pixel signature)", () => {
  function exactPixels(w: number, h: number): Pixels {
    const px = new Uint8ClampedArray(w * h * 4);
    const rows = Math.floor(h / 2);
    for (let y = 0; y < h; y++) {
      const phase = y >= rows;
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        if (phase) {
          const a = ((x / w) * 4 + y * 0.1) * Math.PI * 2;
          px[p] = Math.round((Math.cos(a) * 0.5 + 0.5) * 255);
          px[p + 1] = Math.round((Math.sin(a) * 0.5 + 0.5) * 255);
          px[p + 2] = 0;
        } else {
          const level = 40 + ((x * 7 + y * 3) % 200);
          px[p] = RAMP[level * 3]!;
          px[p + 1] = level;
          px[p + 2] = RAMP[level * 3 + 2]!;
        }
        px[p + 3] = 255;
      }
    }
    return px;
  }

  test("a complete reversible image (even height) hits", () => {
    const w = 64;
    const h = 128;
    expect(recognizeExact(exactPixels(w, h) as Pixels, w, h)).toBe(true);
  });

  test("an odd height after scaling hits too (regression: the old h%2 check rejected it outright)", () => {
    const w = 64;
    const h = 97;
    expect(recognizeExact(exactPixels(w, h) as Pixels, w, h)).toBe(true);
  });

  test("a phase averaged away by scaling (vector collapse) is still recognised as reversible", () => {
    const w = 64;
    const h = 96;
    const src = exactPixels(w, h * 2) as Pixels;
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        for (let c = 0; c < 4; c++)
          px[(y * w + x) * 4 + c] = Math.round(
            (src[((y * 2) * w + x) * 4 + c]! + src[((y * 2 + 1) * w + x) * 4 + c]!) / 2,
          );
    expect(recognizeExact(px as Pixels, w, h)).toBe(true);
  });

  test("an ordinary photo (B channel does not tend to zero) does not hit", () => {
    const w = 64;
    const h = 128;
    const px = new Uint8ClampedArray(w * h * 4);
    let seed = 12345;
    for (let i = 0; i < w * h; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      px[i * 4] = seed & 255;
      px[i * 4 + 1] = (seed >> 8) & 255;
      px[i * 4 + 2] = (seed >> 16) & 255;
      px[i * 4 + 3] = 255;
    }
    expect(recognizeExact(px as Pixels, w, h)).toBe(false);
  });

  test("a pure grey image does not hit (the radius collapses to a point)", () => {
    const w = 64;
    const h = 128;
    const px = new Uint8ClampedArray(w * h * 4).fill(128);
    for (let i = 0; i < w * h; i++) px[i * 4 + 3] = 255;
    expect(recognizeExact(px as Pixels, w, h)).toBe(false);
  });

  test("anything too small is rejected", () => {
    expect(recognizeExact(exactPixels(2, 8) as Pixels, 2, 8)).toBe(false);
  });
});

describe("PNG round trips", () => {
  beforeAll(async () => {
    await startKernel(readWasm());
  });

  test("the image comes out and the tEXt meta is not a character off (the stub chain keeps the row count right)", async () => {
    const meta: Meta = {
      sr: 8000,
      win: 256,
      hop: 64,
      frames: 300,
      bins: 129,
      samples: 19200,
      bits: 8,
      ref: 0,
      exact: false,
    };
    const spec: Spectrum = {
      meta,
      levels: Uint8Array.from({ length: meta.frames * meta.bins }, (_, i) => (i * 7) & 255),
      phaseCos: null,
      phaseSin: null,
    };

    const png = await spectrumToPng(spec);
    const bytes = new Uint8Array(await png.arrayBuffer());
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(readMeta(bytes)).toBe(metaToText(meta));
    const read = await imageToSpectrum(png, "compact.png");
    expect(read.spec.meta).toEqual(meta);
    expect(read.spec.levels).toEqual(spec.levels);
  });

  test("palette-only images read high frequencies from the top", async () => {
    const palette = Uint8Array.from([...RAMP.subarray(0, 3), ...RAMP.subarray(-3)]);
    const bytes = await indexedPng(Uint8Array.of(1, 1, 0, 0), 2, 2, 1, palette, "");
    const { spec, guessed } = await imageToSpectrum(new Blob([bytes]), "palette.png");
    expect(guessed).toBe(true);
    expect([...spec.levels]).toEqual([0, 255, 0, 255]);
  });

  test("an exact PNG round trips at the maximum encoded width", async () => {
    const frames = 65_535;
    const bins = 2;
    const count = frames * bins;
    const meta: Meta = {
      sr: 8000, win: 256, hop: 64, frames, bins,
      samples: frames * 64, bits: 0, ref: -48.3, exact: true, precision: true,
    };
    const spec: Spectrum = {
      meta,
      levels: Uint8Array.from({ length: count }, (_, i) => i & 255),
      phaseCos: null,
      phaseSin: null,
      precision: {
        low: Uint8Array.from({ length: count }, (_, i) => i * 19),
        angle: Uint16Array.from({ length: count }, (_, i) => i * 661),
      },
    };
    const png = await spectrumToPng(spec);
    const info = inspectPng(new Uint8Array(await png.arrayBuffer()));
    expect(info?.width).toBe(frames);
    expect(info?.id).toMatch(/^[a-f0-9]{64}$/);
    const decoded = await imageToSpectrum(png, "exact.png");
    expect(decoded.mode).toBe("exact");
    expect(decoded.spec.meta).toEqual(meta);
    expect(decoded.spec.levels).toEqual(spec.levels);
    expect(decoded.spec.precision).toEqual(spec.precision);
  });

  test.each([[1, 2], [193, 4], [3203, 8]])("branded %i-sample Compact at %i bits has separate rows and identical PCM", async (samples, bits) => {
    const sr = 8000;
    const pcm = Float32Array.from({ length: samples }, (_, i) => 0.37 * Math.cos((2 * Math.PI * 431 * i) / sr));
    const spec = await encode(pcm, sr, { ...VOICE, bits, fineness: 0 });
    const layout = imageLayout(spec.meta.frames);
    const png = await spectrumToPng(spec);
    const info = inspectPng(new Uint8Array(await png.arrayBuffer()))!;
    expect(info.id).toMatch(/^[a-f0-9]{64}$/);
    expect(info.bitDepth).toBe(bits);
    expect(info.width).toBe(layout.width);
    expect(info.height).toBeGreaterThan(spec.meta.bins);
    const indexed = (await readIndexedRamp(info))!;
    expect(new Set(indexed.levels.subarray(layout.width * spec.meta.bins)).size).toBeGreaterThan(1);

    const { spec: imported } = await imageToSpectrum(png, "renamed.png");
    expect(sameSpectrum(spec, imported)).toBe(true);
    expect(await synthesise(imported)).toEqual(await synthesise(spec));
    const repeated = inspectPng(new Uint8Array(await (await spectrumToPng(imported)).arrayBuffer()))!;
    expect(repeated.id).toBe(info.id);
  });

  test("a narrow branded RGB16 PNG preserves phase, waveform and content ID", async () => {
    const sr = 8000;
    const pcm = Float32Array.from({ length: 621 }, (_, i) => 0.35 * Math.cos((2 * Math.PI * 587 * i) / sr));
    const spec = await encode(pcm, sr, { ...VOICE, mode: "exact", fineness: 0 });
    const png = await spectrumToPng(spec);
    const info = inspectPng(new Uint8Array(await png.arrayBuffer()))!;
    expect(info.id).toMatch(/^[a-f0-9]{64}$/);
    expect(info.bitDepth).toBe(16);
    expect(info.width).toBe(imageLayout(spec.meta.frames).width);
    const { mode, spec: imported } = await imageToSpectrum(png, "renamed.png");
    expect(mode).toBe("exact");
    expect(sameSpectrum(spec, imported)).toBe(true);
    expect(await synthesise(imported)).toEqual(await synthesise(spec));

    const pixels = (await readRgb16(info))!;
    const stride = info.width * 6;
    pixels[stride * spec.meta.bins] = pixels[stride * spec.meta.bins]! ^ 0xff;
    const editedFooter = await rgb16Png(info.width, info.height, info.meta!, (y, row) => {
      row.set(pixels.subarray(y * stride, (y + 1) * stride));
    }, () => info.phaseCrc!);
    expect(sameSpectrum(spec, (await imageToSpectrum(editedFooter, "edited.png")).spec)).toBe(true);

    const damagedId = new Uint8Array(await png.arrayBuffer());
    corruptTextCrc(damagedId, "spectrum-id");
    expect(inspectPng(damagedId)?.id).toBeNull();
    expect(sameSpectrum(spec, (await imageToSpectrum(new Blob([damagedId]), "damaged-id.png")).spec)).toBe(true);

    pcm[0] = -pcm[0]!;
    const changed = await spectrumToPng(await encode(pcm, sr, { ...VOICE, mode: "exact", fineness: 0 }));
    expect(inspectPng(new Uint8Array(await changed.arrayBuffer()))?.id).not.toBe(info.id);
  });

  test("content ID matches the published SHA-256 and offline fallback algorithms", async () => {
    const sr = 8000;
    const spec = await encode(Float32Array.of(0.4, -0.3, 0.1), sr, { ...VOICE, mode: "exact", fineness: 0 });
    const metadata = metaToText(spec.meta);
    const precision = spec.precision!;
    const header = Buffer.from(`atools-spectrum-id-v1\n${metadata}\nlevels,low,angles\n`);
    const angles = Buffer.alloc(precision.angle.length * 2);
    for (let i = 0; i < precision.angle.length; i++) angles.writeUInt16LE(precision.angle[i]!, i * 2);
    const planes = [spec.levels, precision.low, angles];
    const expected = createHash("sha256").update(header);
    for (const plane of planes) expected.update(createHash("sha256").update(plane).digest());
    expect(await exportId(spec, metadata)).toBe(expected.digest("hex"));

    let fallback = 0xcbf29ce484222325n;
    for (const plane of [header, ...planes])
      for (const byte of plane) fallback = BigInt.asUintN(64, (fallback ^ BigInt(byte)) * 0x100000001b3n);
    vi.stubGlobal("crypto", undefined);
    try {
      expect(await exportId(spec, metadata)).toBe(fallback.toString(16).padStart(16, "0"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("low-byte corruption discards only the phase in the changed tile", async () => {
    const meta: Meta = {
      sr: 8000, win: 256, hop: 64, frames: 96, bins: 129,
      samples: 6101, bits: 0, ref: 0, exact: true, precision: true,
    };
    const levels = new Uint8Array(meta.frames * meta.bins).fill(192);
    const clean = await spectrumToPng({
      meta, levels, phaseCos: null, phaseSin: null,
      precision: { low: new Uint8Array(levels.length), angle: new Uint16Array(levels.length).fill(16384) },
    });
    const info = inspectPng(new Uint8Array(await clean.arrayBuffer()))!;
    expect(info.phaseCrc).toMatch(/^[0-9a-f]{120}$/);
    const pixels = (await readRgb16(info))!;
    for (let x = 0; x < imageLayout(meta.frames).repeat; x++) pixels[x * 6 + 1] = pixels[x * 6 + 1]! ^ 128;
    const stride = info.width * 6;
    const damaged = await rgb16Png(info.width, info.height, info.meta!,
      (y, row) => row.set(pixels.subarray(y * stride, (y + 1) * stride)),
      () => info.phaseCrc!);
    const decoded = await imageToSpectrum(damaged, "phase.png");
    expect(decoded.mode).toBe("degraded");
    expect(decoded.spec.meta).toEqual(meta);
    expect(decoded.spec.levels).toEqual(levels);
    const precision = decoded.spec.precision!;
    const checked = (cell: number) => (precision.valid![cell >>> 3]! & (1 << (cell & 7))) !== 0;
    expect(checked(128)).toBe(false);
    expect(checked(65 * meta.bins + 128)).toBe(true);
    expect(precision.angle[65 * meta.bins + 128]).toBe(16384);
    expect(checked(0)).toBe(true);
  });

  test("an unsealed 8-bit expansion is read as magnitude, not phase", async () => {
    const meta: Meta = {
      sr: 8000, win: 256, hop: 64, frames: 4, bins: 129,
      samples: 199, bits: 0, ref: 0, exact: true, precision: true,
    };
    const duplicated = await rgb16Png(meta.frames, meta.bins, metaToText(meta), (_, row) => {
      for (let i = 0; i < row.length; i += 6)
        for (let c = 0; c < 3; c++) row[i + 2 * c] = row[i + 2 * c + 1] = RAMP[160 * 3 + c]!;
    });
    const decoded = await imageToSpectrum(duplicated, "phase.png");
    expect(decoded.mode).toBe("degraded");
    expect(decoded.spec.levels.every(v => v === 160)).toBe(true);
    expect(decoded.spec.precision).toBeUndefined();
    expect(decoded.spec.phaseCos).toBeNull();
  });

  test("a corrupt checksum chunk cannot promote modified pixels to trusted phase", async () => {
    const meta: Meta = {
      sr: 8000, win: 256, hop: 64, frames: 4, bins: 129,
      samples: 199, bits: 0, ref: 0, exact: true, precision: true,
    };
    const levels = new Uint8Array(meta.frames * meta.bins).fill(192);
    const clean = await spectrumToPng({
      meta, levels, phaseCos: null, phaseSin: null,
      precision: { low: new Uint8Array(levels.length), angle: new Uint16Array(levels.length).fill(16384) },
    });
    const damaged = new Uint8Array(await clean.arrayBuffer());
    corruptTextCrc(damaged, "spectrum-crc");
    expect(inspectPng(damaged)?.phaseCrc).toBe("");
    const decoded = await imageToSpectrum(new Blob([damaged]), "phase.png");
    expect(decoded.mode).toBe("degraded");
    expect(decoded.spec.levels).toEqual(levels);
    expect(decoded.spec.precision).toBeUndefined();
  });

  test("rejects PNG metadata that would expand both sides of the sampling grid", async () => {
    const meta: Meta = {
      sr: 8000, win: 256, hop: 64, frames: 65_535, bins: 8,
      samples: 4_194_240, bits: 0, ref: 0, exact: true,
    };
    const bytes = await rgbaPng(new Uint8ClampedArray(32_000 * 4), 1, 32_000, metaToText(meta));
    await expect(imageToSpectrum(new Blob([bytes]), "crossed.png")).rejects.toThrow(t("errImageGeometry"));
  });

  test("transparent legacy pixels carry neither magnitude nor phase", async () => {
    const meta: Meta = {
      sr: 8000, win: 256, hop: 64, frames: 2, bins: 2,
      samples: 128, bits: 0, ref: 0, exact: true,
    };
    const pixels = Uint8ClampedArray.of(
      255, 255, 255, 0, 255, 255, 255, 255,
      255, 255, 255, 0, 255, 255, 255, 255,
      255, 128, 0, 0, 255, 128, 0, 255,
      255, 128, 0, 0, 255, 128, 0, 255,
    );
    const bytes = await rgbaPng(pixels, 2, 4, metaToText(meta));
    const { spec } = await imageToSpectrum(new Blob([bytes]), "transparent.png");
    expect(spec.levels).toEqual(Uint8Array.of(0, 0, 255, 255));
    expect(spec.phaseW).toEqual(Uint8Array.of(0, 0, 255, 255));
  });

  test("legacy phase with spatial off-ring contamination is retained only as a local prior", async () => {
    const meta: Meta = {
      sr: 8000, win: 256, hop: 64, frames: 8, bins: 129,
      samples: 453, bits: 0, ref: 0, exact: true,
    };
    const pixels = new Uint8ClampedArray(meta.frames * meta.bins * 8);
    for (let y = 0; y < 2 * meta.bins; y++) {
      for (let x = 0; x < meta.frames; x++) {
        const p = 4 * (y * meta.frames + x);
        if (y < meta.bins) pixels.set([RAMP[180 * 3]!, 180, RAMP[180 * 3 + 2]!, 255], p);
        else pixels.set([128, 255, x < 2 ? 255 : 0, 255], p);
      }
    }
    const bytes = await rgbaPng(pixels, meta.frames, 2 * meta.bins, metaToText(meta));
    const decoded = await imageToSpectrum(new Blob([bytes]), "legacy.png");
    expect(decoded.mode).toBe("degraded");
    expect(decoded.spec.meta).toEqual(meta);
    expect(decoded.spec.phaseWeak).toBe(true);
    expect(decoded.spec.phaseW?.[0]).toBe(0);
    expect(decoded.spec.phaseW?.[2 * meta.bins]).toBeGreaterThan(250);
  });
});

describe("resampling spectrum images", () => {
  test("bounds legacy phase resampling when shrinking width and growing height", () => {
    const pixels = new Uint8ClampedArray(16_000 * 4);
    expect(() => samplePhase(pixels, 16_000, 0, 1, 8, 2_049)).toThrow(t("errImageGeometry"));
  });

  test("upsampling uses pixel centers instead of copying whole columns", () => {
    const white = [255, 255, 255, 255];
    const black = [0, 0, 0, 255];
    const out = sampleLevels(Uint8ClampedArray.from([...black, ...white]), 2, 0, 1, 4, 1);
    expect(out[0]).toBe(0);
    expect(out[1]).toBeGreaterThan(0);
    expect(out[2]).toBeGreaterThan(out[1]!);
    expect(out[2]).toBeLessThan(255);
    expect(out[3]).toBe(255);
  });

  test("legacy phase keeps trustworthy local directions and rejects off-ring colors", () => {
    const signed = Uint8ClampedArray.of(255, 128, 0, 255, 255, 255, 255, 255, 128, 0, 0, 255);
    const { cos, sin, w } = samplePhase(signed, 3, 0, 1, 3, 1);
    expect(w[0]).toBeGreaterThan(250);
    expect(cos[0]).toBe(255);
    expect(w[1]).toBe(0);
    expect(w[2]).toBeGreaterThan(250);
    expect(sin[2]).toBe(0);
  });
});

test.each([
  ["metadata stripping", null, false, 256],
  ["bottom cropping", null, true, 256],
  ["left and bottom cropping", "left", true, 256],
  ["right and bottom cropping", "right", true, 4096],
] as const)("inset tickets recover Compact geometry after %s", async (_, side, trimText, win) => {
  await startKernel(readWasm());
  const meta: Meta = { sr: 8000, win, hop: win / 4, frames: 64, bins: 71, samples: 16 * win, bits: 8, ref: 0, exact: false };
  const levels = Uint8Array.from({ length: meta.frames * meta.bins }, (_, i) => ((side ? i % meta.bins : i) * 17) & 255);
  const png = await spectrumToPng({ meta, levels, phaseCos: null, phaseSin: null });
  const indexed = (await readIndexedRamp(new Uint8Array(await png.arrayBuffer())))!;
  const width = side ? indexed.width / 2 : indexed.width;
  const left = side === "left" ? width : 0;
  const ticketEnd = meta.bins + signatureTicketOffset(indexed.width) + stubRows();
  expect(ticketEnd).toBeLessThan(indexed.height);
  const cropped = await indexedPng((y, row) => {
    const start = y * indexed.width + left;
    row.set(indexed.levels.subarray(start, start + width));
  }, width, trimText ? ticketEnd : indexed.height, 8, RAMP, "");
  const parts = [cropped.subarray(0, 8)];
  const view = new DataView(cropped.buffer, cropped.byteOffset, cropped.byteLength);
  for (let at = 8; at + 12 <= cropped.length;) {
    const next = at + 12 + view.getUint32(at);
    if (String.fromCharCode(...cropped.subarray(at + 4, at + 8)) !== "tEXt") parts.push(cropped.subarray(at, next));
    at = next;
  }
  const stripped = new Blob(parts);
  expect(inspectPng(new Uint8Array(await stripped.arrayBuffer()))?.meta).toBeNull();
  const decoded = await imageToSpectrum(stripped, "anonymous.png");
  expect(decoded.spec.meta).toEqual(meta);
  expect(decoded.spec.levels).toEqual(levels);
});

test("an anonymous ramp image keeps a horizontal line even at the expected signature position", async () => {
  await startKernel(readWasm());
  const width = 320;
  const height = imageLayout(width).rows + 6;
  const indices = new Uint8Array(width * height);
  indices.fill(1, 6 * width, 8 * width);
  const palette = Uint8Array.from([0, 85, 170, 255].flatMap(level => Array.from(RAMP.subarray(level * 3, level * 3 + 3))));
  const bytes = await indexedPng(indices, width, height, 2, palette, "");
  const decoded = await imageToSpectrum(new Blob([bytes]), "anonymous.png");
  expect(decoded.spec.meta.bins).toBe(height);
  expect(decoded.spec.levels).toContain(85);
});

test.each([
  ["entire signature", false],
  ["plaintext below the inset ticket", true],
] as const)("removing the %s preserves sealed RGB16 phase", async (_, keepTicket) => {
  await startKernel(readWasm());
  const spec = await encode(Float32Array.of(0.2, -0.25, 0.125), 8000, { ...VOICE, mode: "exact", fineness: 0 });
  const png = await spectrumToPng(spec);
  const info = inspectPng(new Uint8Array(await png.arrayBuffer()))!;
  const pixels = (await readRgb16(info))!;
  const stride = info.width * 6;
  const height = spec.meta.bins + (keepTicket ? signatureTicketOffset(info.width) + stubRows() : 0);
  expect(height).toBeLessThan(info.height);
  const cropped = await rgb16Png(info.width, height, info.meta!,
    (y, row) => row.set(pixels.subarray(y * stride, (y + 1) * stride)), () => info.phaseCrc!);
  const decoded = await imageToSpectrum(cropped, "cropped.png");
  expect(decoded.mode).toBe("exact");
  expect(sameSpectrum(decoded.spec, spec)).toBe(true);
});

test("inset geometry and the native seal preserve RGB16 phase when metadata is lost", async () => {
  await startKernel(readWasm());
  const original = await encode(Float32Array.of(0.2, -0.25, 0.125), 8000, { ...VOICE, mode: "exact", fineness: 0 });
  const png = await spectrumToPng(original);
  const info = inspectPng(new Uint8Array(await png.arrayBuffer()))!;
  const pixels = (await readRgb16(info))!;
  const stride = info.width * 6;
  const height = original.meta.bins + signatureTicketOffset(info.width) + stubRows();
  const anonymous = await rgb16Png(info.width, height, "",
    (y, row) => row.set(pixels.subarray(y * stride, (y + 1) * stride)), () => info.phaseCrc!);
  const decoded = await imageToSpectrum(anonymous, "anonymous.png");
  expect(decoded.mode).toBe("degraded");
  expect(decoded.guessed).toBe(true);
  expect(decoded.spec.meta).toEqual({ ...original.meta, ref: 0, samples: original.meta.hop });
  expect(decoded.spec.precision).toEqual(original.precision);
  expect(decoded.spec.levels).toEqual(original.levels);
});

test("an anonymous one-frame Compact export retains its largest window", async () => {
  await startKernel(readWasm());
  const meta: Meta = { sr: 48000, win: 4096, hop: 1024, frames: 1, bins: 255, samples: 1024, bits: 8, ref: 0, exact: false };
  const levels = Uint8Array.from({ length: meta.bins }, (_, i) => i);
  const png = await spectrumToPng({ meta, levels, phaseCos: null, phaseSin: null });
  const indexed = (await readIndexedRamp(new Uint8Array(await png.arrayBuffer())))!;
  const height = meta.bins + signatureTicketOffset(indexed.width) + stubRows();
  const bytes = await indexedPng(indexed.levels, indexed.width, height, 8, RAMP, "");
  const decoded = await imageToSpectrum(new Blob([bytes]), "anonymous.png");
  expect(decoded.spec.meta).toEqual(meta);
  expect(decoded.spec.levels).toEqual(levels);
});
