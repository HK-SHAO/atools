import { describe, expect, test, vi } from "vite-plus/test";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeAudioFile as decodeAudio, mixdown, sniffAudio } from "./audio";
import { decodeAudioFallback } from "./audio-codecs";
import type { Samples } from "./arrays";
import { t } from "./i18n";
import { wavFile } from "./wav";

const decodeAudioFile = (data: ArrayBuffer) => decodeAudio(data, decodeAudioFallback);

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "../..", "fixtures");

const fixtureBytes = async (name: string): Promise<ArrayBuffer> => {
  const bytes = await readFile(join(FIXTURES, name));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
};

const bytes = (...xs: number[]): Uint8Array => Uint8Array.from(xs);
const ascii = (s: string): Uint8Array => {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
};

test("24-bit WAV retains quiet signed samples and pads odd data lengths", async () => {
  const source = Float32Array.of(-1, -0.000001, 0.125, 0.000002, 0.875);
  const bytes = new Uint8Array(await (await wavFile(source, 48_000)).arrayBuffer());
  const header = new DataView(bytes.buffer);
  expect(header.getUint32(4, true)).toBe(bytes.length - 8);
  expect(header.getUint16(32, true)).toBe(3);
  expect(header.getUint16(34, true)).toBe(24);
  expect(header.getUint32(40, true)).toBe(source.length * 3);
  expect(bytes.length).toBe(60);
  const decoded = await decodeAudioFile(bytes.buffer);
  expect(decoded.sr).toBe(48_000);
  expect(decoded.pcm.length).toBe(source.length);
  for (let i = 0; i < source.length; i++)
    expect(Math.abs(decoded.pcm[i]! - source[i]!)).toBeLessThan(1 / 0x800000);
});

describe("sniffAudio (audio container detection)", () => {
  test("both AMR-NB and AMR-WB headers", () => {
    expect(sniffAudio(ascii("#!AMR\n"))).toContain("AMR");
    expect(sniffAudio(ascii("#!AMR-WB\n"))).toContain("AMR");
  });

  test("both SILK headers (WeChat voice notes)", () => {
    expect(sniffAudio(bytes(0x02, 0x23, 0x21, 0x53, 0x49, 0x4c, 0x4b, 0x5f, 0x56, 0x33))).toContain(
      "SILK",
    );
    expect(sniffAudio(ascii("#!SILK_V3"))).toContain("SILK");
  });

  test("3GP (call recordings)", () => {
    const b = new Uint8Array(16);
    b.set(ascii("ftyp"), 4);
    b.set(ascii("3gp5"), 8);
    expect(sniffAudio(b)).toContain("3GP");
  });

  test("M4A (ftyp M4A_)", () => {
    const b = new Uint8Array(16);
    b.set(ascii("ftyp"), 4);
    b.set(ascii("M4A "), 8);
    expect(sniffAudio(b)).toContain("M4A");
  });

  test("WAV / OGG / FLAC / MP3 (ID3 and a bare frame header)", () => {
    expect(sniffAudio(ascii("RIFFxxxxWAVE"))).toContain("WAV");
    expect(sniffAudio(ascii("OggS"))).toContain("OGG");
    expect(sniffAudio(ascii("fLaC"))).toContain("FLAC");
    expect(sniffAudio(ascii("ID3xxxx"))).toContain("MP3");
    expect(sniffAudio(bytes(0xff, 0xfb, 0x90, 0x00))).toContain("MP3");
  });

  test("WebM/MKV (EBML magic) and bare AAC ADTS streams", () => {
    expect(sniffAudio(bytes(0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5))).toContain("WebM");
    expect(sniffAudio(bytes(0xff, 0xf1, 0x50, 0x80))).toContain("AAC");
    expect(sniffAudio(bytes(0xff, 0xf9, 0x50, 0x80))).toContain("AAC");
  });

  test("identifies AAC after an ID3v2 tag and footer", () => {
    const file = new Uint8Array(25);
    file.set(ascii("ID3"));
    file[3] = 4;
    file[5] = 0x10;
    file[9] = 1;
    file.set(ascii("3DI"), 11);
    file.set(bytes(0xff, 0xf1, 0x50, 0x80), 21);
    expect(sniffAudio(file)).toBe("AAC/ADTS");
  });

  test("the Ogg container tells Opus from Vorbis by the first packet's magic", () => {
    for (const [magic, result] of [["OpusHead", "OGG/Opus"], ["\x01vorbis", "OGG/Vorbis"], ["\x7fFLAC", "OGG/FLAC"]]) {
      const ogg = new Uint8Array(40);
      ogg.set(ascii("OggS"));
      ogg[26] = 2;
      ogg.set(ascii(magic!), 29);
      expect(sniffAudio(ogg)).toBe(result);
    }
  });

  test("unrecognised input returns an empty string", () => {
    expect(sniffAudio(bytes(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13))).toBe("");
  });
});

describe("decodeAudioFile (AMR-only decoding)", () => {
  const fixture = () => fixtureBytes("speech-nb.amr");

  test("a real AMR-NB speech sample", async () => {
    const { pcm, sr } = await decodeAudioFile(await fixture());
    expect(sr).toBe(8000);
    expect(pcm.length / sr).toBeGreaterThan(30);
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]!));
    expect(peak).toBeGreaterThan(0.1);
  });

  test("a truncated AMR decodes on a best-effort basis without throwing", async () => {
    const { pcm, sr } = await decodeAudioFile((await fixture()).slice(0, 2000));
    expect(sr).toBe(8000);
    expect(pcm.length).toBeGreaterThan(0);
  });

  test("synthetic AMR-WB aligns frame by frame (ToC + 23-byte payload = 1 frame, FT0)", async () => {
    const magic = ascii("#!AMR-WB\n");
    const frames = 10;
    const b = new Uint8Array(magic.length + frames * 24);
    b.set(magic);
    for (let i = 0; i < frames; i++) b[magic.length + i * 24] = 0b1100_0000;
    const { pcm, sr } = await decodeAudioFile(b.buffer);
    expect(sr).toBe(16000);
    expect(pcm.length).toBe(frames * 320);
  });

  test("damaged AMR does not crash either (lenient decoding)", async () => {
    const bad = new Uint8Array(64);
    bad.set(ascii("#!AMR\nxxx"));
    const { pcm, sr } = await decodeAudioFile(bad.buffer);
    expect(sr).toBe(8000);
    expect(pcm.length).toBeGreaterThan(0);
  });
});

describe("decodeAudioFile (fallback matrix across formats)", () => {
  const load = fixtureBytes;

  const peakOf = (pcm: Samples): number => {
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]!));
    return peak;
  };

  const ok = (r: { pcm: Samples; sr: number }, sr: number, min = 0.3) => {
    expect(r.sr).toBe(sr);
    expect(r.pcm.length / r.sr).toBeGreaterThan(1.0);
    expect(peakOf(r.pcm)).toBeGreaterThan(min);
  };

  test("wav (full PCM fallback)", async () => ok(await decodeAudioFile(await load("tone.wav")), 44100));
  test("WAV fallback respects an odd-sized RIFF chunk before the format and audio data", async () => {
    const original = new Uint8Array(await load("tone.wav"));
    const padded = new Uint8Array(original.length + 10);
    padded.set(original.subarray(0, 12));
    padded.set(ascii("JUNK"), 12);
    padded[16] = 1;
    padded[20] = 0x75;
    padded.set(original.subarray(12), 22);
    new DataView(padded.buffer).setUint32(4, padded.length - 8, true);
    await expect(decodeAudioFallback(padded, "WAV")).resolves.toEqual(await decodeAudioFallback(original, "WAV"));
  });

  test("compressed formats use the bounded decoder at the source rate without changing sample counts", async () => {
    const native = vi.fn();
    vi.stubGlobal("OfflineAudioContext", native);
    try {
      for (const [file, rate, length] of [
        ["tone.mp3", 44100, 52920], ["tone.flac", 44100, 52920],
        ["tone-vorbis.ogg", 44100, 52920], ["tone-opus.ogg", 48000, 57600],
      ] as const) {
        const decoded = await decodeAudioFile(await load(file));
        ok(decoded, rate);
        expect(decoded.pcm.length).toBe(length);
      }
      expect(native).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a FLAC over the sample budget is rejected from STREAMINFO before decoding", async () => {
    const data = await load("tone.flac");
    new DataView(data).setUint32(22, 33_000_000);
    const fallback = vi.fn(decodeAudioFallback);
    await expect(decodeAudio(data, fallback)).rejects.toThrow(t("errAudioDuration"));
    expect(fallback).not.toHaveBeenCalled();
  });
  test("FLAC can stream when the sample total is unknown", async () => {
    const data = await load("tone.flac");
    const expected = await decodeAudioFile(data);
    new DataView(data).setUint32(22, 0);
    await expect(decodeAudioFile(data)).resolves.toEqual(expected);
  });

  test("a truncated mp3 decodes on a best-effort basis without throwing", async () => {
    const { pcm, sr } = await decodeAudioFile((await load("tone.mp3")).slice(0, 3000));
    expect(sr).toBe(44100);
    expect(pcm.length).toBeGreaterThan(0);
  });

  test("utterly unrecognised data throws with help text", async () => {
    const junk = new Uint8Array(1024);
    for (let i = 0; i < junk.length; i++) junk[i] = (i * 37 + 11) & 0xff;
    await expect(decodeAudioFile(junk.buffer)).rejects.toThrow("MP3");
  });

  test("abort prevents opening a fallback decoder", async () => {
    const fallback = vi.fn(decodeAudioFallback);
    const controller = new AbortController();
    controller.abort();
    await expect(decodeAudio(await load("tone.mp3"), fallback, controller.signal)).rejects.toThrow();
    expect(fallback).not.toHaveBeenCalled();
  });

  test("mixdown replaces non-finite samples without losing other channels", () => {
    const mono = mixdown([Float32Array.of(NaN, Infinity, -0.5), Float32Array.of(0.5, -0.5, 0.5)], 8000);
    expect([...mono.pcm]).toEqual([0.25, -0.25, 0]);
  });
});
