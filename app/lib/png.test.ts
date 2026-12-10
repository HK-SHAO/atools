import { describe, expect, test } from "vite-plus/test";
import { RAMP } from "./palette";
import { crc32, indexedPng, inspectPng, isPng, readIndexedRamp, readMeta, readRgbaPng, rgbaPng } from "./png";

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function chunk(type: string, data: number[]): number[] {
  const body = [...type.split("").map(c => c.charCodeAt(0)), ...data];
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const len = data.length;
  return [(len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...body, (crc >>> 24) & 255, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255];
}

const IHDR = chunk("IHDR", [0, 0, 0, 8, 0, 0, 0, 12, 8, 6, 0, 0, 0]);
const IEND = chunk("IEND", []);
const plain = Uint8Array.from([...SIGNATURE, ...IHDR, ...IEND]);

function walk(png: Uint8Array): { type: string; ok: boolean }[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out: { type: string; ok: boolean }[] = [];
  let at = 8;
  while (at + 12 <= png.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(png[at + 4]!, png[at + 5]!, png[at + 6]!, png[at + 7]!);
    let crc = 0xffffffff;
    for (let i = at + 4; i < at + 8 + len; i++) {
      crc ^= png[i]!;
      for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    out.push({ type, ok: ((crc ^ 0xffffffff) >>> 0) === view.getUint32(at + 8 + len) });
    at += 12 + len;
  }
  return out;
}

describe("png metadata chunk", () => {
  test("computes standard CRC-32 both whole and incrementally", () => {
    const bytes = new TextEncoder().encode("123456789");
    expect(crc32(bytes, 0, bytes.length)).toBe(0xcbf43926);
    expect(crc32(bytes, 3, bytes.length, crc32(bytes, 0, 3))).toBe(0xcbf43926);
  });

  test("detects png", () => {
    expect(isPng(plain)).toBe(true);
    expect(isPng(Uint8Array.from([1, 2, 3, 4]))).toBe(false);
  });

  test("round trips a text chunk without breaking the file", async () => {
    const text = "[4,8000,256,64,1,2,24,0,0,1]";
    const out = await rgbaPng(new Uint8ClampedArray(8), 1, 2, text);
    expect(isPng(out)).toBe(true);
    expect(walk(out).map(c => c.type)).toEqual(["IHDR", "tEXt", "IDAT", "IEND"]);
    expect(walk(out).every(c => c.ok)).toBe(true);
    expect(readMeta(out)).toBe(text);
  });

  test("returns null when absent", () => {
    expect(readMeta(plain)).toBeNull();
    expect(readMeta(Uint8Array.from([1, 2, 3]))).toBeNull();
  });

  test("duplicate or oversized ancillary metadata leaves the pixels readable", async () => {
    const pixels = Uint8ClampedArray.of(32, 64, 90, 255);
    const good = await rgbaPng(pixels, 1, 1, "first");
    const extra = chunk("tEXt", [...new TextEncoder().encode("spectrum\0second")]);
    const duplicate = Uint8Array.from([...good.subarray(0, 33), ...extra, ...good.subarray(33)]);
    const oversized = await rgbaPng(pixels, 1, 1, "x".repeat(1025));
    for (const png of [duplicate, oversized]) {
      expect(readMeta(png)).toBeNull();
      expect(await readRgbaPng(png)).toEqual(pixels);
    }
  });

  test("discards corrupt metadata and rejects malformed PNG structure", async () => {
    const pixels = new Uint8ClampedArray(8);
    const good = await rgbaPng(pixels, 1, 2, "trusted");
    const corrupt = good.slice();
    const corruptAt = 33 + 8 + "spectrum\0trusted".length;
    corrupt[corruptAt] = corrupt[corruptAt]! ^ 1;
    expect(readMeta(corrupt)).toBeNull();
    expect(await readRgbaPng(corrupt)).toEqual(pixels);

    const duplicate = Uint8Array.from([...SIGNATURE, ...IHDR, ...IHDR, ...IEND]);
    expect(readMeta(duplicate)).toBeNull();
    const shortHeader = Uint8Array.from([...SIGNATURE, ...chunk("IHDR", [0, 0, 0, 1]), ...IEND]);
    expect(readMeta(shortHeader)).toBeNull();
    const zeroWidth = Uint8Array.from([
      ...SIGNATURE,
      ...chunk("IHDR", [0, 0, 0, 0, 0, 0, 0, 12, 8, 6, 0, 0, 0]),
      ...IEND,
    ]);
    expect(readMeta(zeroWidth)).toBeNull();
  });

  test("requires supported critical chunks and valid color headers", async () => {
    const good = await rgbaPng(new Uint8ClampedArray(4), 1, 1, "valid");
    const withChunk = (type: string, data: number[]) =>
      Uint8Array.from([...good.subarray(0, 33), ...chunk(type, data), ...good.subarray(33)]);
    expect(inspectPng(withChunk("vpAg", [1]))).not.toBeNull();
    expect(inspectPng(withChunk("VpAg", [1]))).toBeNull();
    expect(inspectPng(withChunk("vp1g", [1]))).toBeNull();
    const header = [...good.subarray(16, 29)];
    header[8] = 4;
    expect(inspectPng(Uint8Array.from([
      ...SIGNATURE, ...chunk("IHDR", header), ...good.subarray(33),
    ]))).toBeNull();
  });

  test("reads split IDAT data and caps total chunk traversal", async () => {
    const pixels = Uint8ClampedArray.of(20, 40, 60, 255);
    const good = await rgbaPng(pixels, 1, 1, "valid");
    const idat = 33 + 12 + "spectrum\0valid".length;
    const body = good.subarray(idat + 8, good.length - IEND.length - 4);
    const split = Uint8Array.from([
      ...good.subarray(0, idat),
      ...chunk("IDAT", []),
      ...Array.from(body, byte => chunk("IDAT", [byte])).flat(),
      ...IEND,
    ]);
    expect(await readRgbaPng(split)).toEqual(pixels);

    const empty = chunk("vpAg", []);
    const extra = 65_536 * empty.length;
    const crowded = new Uint8Array(good.length + extra);
    crowded.set(good.subarray(0, idat));
    for (let i = idat; i < idat + extra; i += empty.length) crowded.set(empty, i);
    crowded.set(good.subarray(idat), idat + extra);
    expect(inspectPng(crowded)).toBeNull();
  });
});

describe("indexed ramp", () => {
  test("requires a palette and leaves transparency to the image decoder", async () => {
    const palette = Uint8Array.from([...RAMP.subarray(0, 3), ...RAMP.subarray(255 * 3, 256 * 3)]);
    const good = await indexedPng(Uint8Array.of(0, 1), 2, 1, 1, palette, "valid");
    const afterPalette = 33 + 12 + palette.length;
    const without = Uint8Array.from([...good.subarray(0, 33), ...good.subarray(afterPalette)]);
    expect(inspectPng(without)).toBeNull();
    const transparent = Uint8Array.from([
      ...good.subarray(0, afterPalette), ...chunk("tRNS", [255, 0]), ...good.subarray(afterPalette),
    ]);
    expect(inspectPng(transparent)).not.toBeNull();
    expect(await readIndexedRamp(transparent)).toBeNull();
  });

  test("a damaged optional phase-cue chunk leaves the magnitudes readable", async () => {
    const palette = Uint8Array.from([...RAMP.subarray(0, 3), ...RAMP.subarray(255 * 3, 256 * 3)]);
    const cues = Uint8Array.of(17, 83, 51);
    const clean = await indexedPng(Uint8Array.of(0, 1), 2, 1, 1, palette, "meta", cues);
    expect(inspectPng(clean)?.cues).toEqual(cues);
    const damaged = clean.slice();
    const offset = damaged.findIndex((v, i) => v === 115 && damaged[i + 1] === 112 &&
      damaged[i + 2] === 72 && damaged[i + 3] === 67);
    expect(offset).toBeGreaterThan(0);
    damaged[offset + 4] = damaged[offset + 4]! ^ 1;
    expect(inspectPng(damaged)?.cues).toBeNull();
    expect((await readIndexedRamp(damaged))?.levels).toEqual(Uint8Array.of(0, 255));
  });

  for (const depth of [1, 2, 4, 8]) {
    test(`round trips at bit depth ${depth}`, async () => {
      const steps = (1 << depth) - 1;
      const width = 37;
      const height = 12;
      const indices = new Uint8Array(width * height);
      for (let i = 0; i < indices.length; i++) indices[i] = (i * 7) % (1 << depth);

      const palette = new Uint8Array((1 << depth) * 3);
      for (let q = 0; q <= steps; q++) {
        const lv = Math.min(255, Math.round((Math.min(q, steps) * 255) / steps));
        palette[q * 3] = RAMP[lv * 3]!;
        palette[q * 3 + 1] = RAMP[lv * 3 + 1]!;
        palette[q * 3 + 2] = RAMP[lv * 3 + 2]!;
      }

      const bytes = await indexedPng(indices, width, height, depth, palette, "x");
      const got = await readIndexedRamp(bytes);
      expect(got).not.toBeNull();
      expect([got!.width, got!.height]).toEqual([width, height]);
      for (let i = 0; i < indices.length; i++) {
        const want = Math.min(255, Math.round((Math.min(indices[i]!, steps) * 255) / steps));
        expect(got!.levels[i]).toBe(want);
      }
    });
  }

  test("rejects corrupt chunks, decompression excess, and truncated files", async () => {
    const palette = Uint8Array.from([...RAMP.subarray(0, 3), ...RAMP.subarray(255 * 3, 256 * 3)]);
    const bytes = await indexedPng(new Uint8Array(16), 4, 4, 1, palette, "x");

    const badCrc = bytes.slice();
    const badCrcAt = badCrc.length - IEND.length - 1;
    badCrc[badCrcAt] = badCrc[badCrcAt]! ^ 1;
    expect(await readIndexedRamp(badCrc)).toBeNull();
    expect(await readIndexedRamp(bytes.subarray(0, bytes.length - 3))).toBeNull();

    const bomb = bytes.slice();
    const view = new DataView(bomb.buffer);
    view.setUint32(20, 1);
    const headerCrc = chunk("IHDR", [...bomb.subarray(16, 29)]).slice(-4);
    bomb.set(headerCrc, 29);
    expect(await readIndexedRamp(bomb)).toBeNull();
  });

  test("deterministic malformed PNG mutations never throw", async () => {
    const palette = Uint8Array.from([...RAMP.subarray(0, 3), ...RAMP.subarray(255 * 3, 256 * 3)]);
    const source = await indexedPng(new Uint8Array(64), 8, 8, 1, palette, "x");
    let seed = 0x9e3779b9;
    for (let i = 0; i < 200; i++) {
      seed = Math.imul(seed ^ (seed >>> 16), 0x21f0aaad) | 0;
      const cut = Math.abs(seed) % (source.length + 1);
      const mutated = source.slice(0, cut);
      if (mutated.length) {
        const at = Math.abs(seed >>> 8) % mutated.length;
        mutated[at] = mutated[at]! ^ (1 << (i % 8));
      }
      expect(() => readMeta(mutated)).not.toThrow();
      await expect(readIndexedRamp(mutated)).resolves.toBeDefined();
    }
  });
});
