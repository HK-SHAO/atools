import type { Samples } from "./arrays";
import { t } from "./i18n";
import { SR_MAX, SR_MIN } from "./params";

export interface Decoded {
  pcm: Samples;
  sr: number;
}

export const MAX_AUDIO_BYTES = 64 * 1024 * 1024;

export function sniffAudio(b: Uint8Array): string {
  const ascii = (at: number, len: number): string =>
    String.fromCharCode(...b.subarray(at, at + len));
  if (b.length > 12) {
    const brand = ascii(8, 4);
    if (brand.startsWith("3gp")) return "3GP";
    if (ascii(4, 4) === "ftyp") return "M4A/MP4";
  }
  if (ascii(0, 5) === "#!AMR") return "AMR";
  if (ascii(1, 9) === "#!SILK_V3" || ascii(0, 9) === "#!SILK_V3") return "SILK";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "WebM/MKV";
  if (ascii(0, 4) === "OggS") return ascii(28, 8) === "OpusHead" ? "OGG/Opus" : "OGG";
  if (ascii(0, 4) === "fLaC") return "FLAC";
  if (ascii(0, 4) === "RIFF") return "WAV";
  if (ascii(0, 3) === "ID3") return "MP3";
  if (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)
    return (b[1]! & 0x06) === 0 ? "AAC/ADTS" : "MP3";
  return "";
}

type MetaParser = { parseMeta(bytes: Uint8Array): { sampleRate?: number } | null };

const META_PARSERS: Record<string, () => Promise<MetaParser>> = {
  OGG: () => import("@audio/decode-vorbis/meta"),
  "OGG/Opus": () => import("@audio/decode-opus/meta"),
};

const DECODE_RATE = 48000;
const MAX_CHANNEL_SAMPLES = 32_000_000;

function checkSampleSize(samples: number, channels: number): void {
  if (samples * channels > MAX_CHANNEL_SAMPLES) throw new Error(t("errAudioDuration"));
}

function waveRate(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return 0;
  let rate = 0;
  let channels = 0;
  let align = 0;
  let samplesPerBlock = 1;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = view.getUint32(offset);
    const len = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (id === 0x666d7420 && len >= 16 && start + len <= bytes.length) {
      let format = view.getUint16(start, true);
      if (format === 0xfffe && len >= 40) format = view.getUint16(start + 24, true);
      channels = view.getUint16(start + 2, true);
      rate = view.getUint32(start + 4, true);
      align = view.getUint16(start + 12, true);
      samplesPerBlock = 1;
      const bits = view.getUint16(start + 14, true);
      if (channels < 1 || channels > 32 || align < 1) throw new Error(t("errAudioFormat"));
      if (format === 2 || format === 17) {
        const overhead = (format === 2 ? 7 : 4) * channels;
        const maximum = Math.floor((align - overhead) * 2 / channels) + (format === 2 ? 2 : 1);
        samplesPerBlock = len >= 20 ? view.getUint16(start + 18, true) || maximum : maximum;
        if (align < overhead || samplesPerBlock < 1 || samplesPerBlock > maximum)
          throw new Error(t("errAudioFormat"));
      } else if (format === 1 || format === 3 || format === 6 || format === 7) {
        if (align < channels * Math.max(1, Math.ceil(bits / 8))) throw new Error(t("errAudioFormat"));
      }
    }
    if (id === 0x64617461 && channels > 0) {
      const body = bytes.length - start;
      const size = len === 0 ? body : Math.min(len, body);
      checkSampleSize(Math.floor(size / align) * samplesPerBlock, channels);
      return rate;
    }
    offset = start + len + (len & 1);
  }
  return rate;
}

function flacRate(bytes: Uint8Array): number {
  if (bytes.length < 42) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x664c6143 || (view.getUint32(4) & 0x7fffffff) !== 34) return 0;
  const info = view.getUint32(18);
  const rate = info >>> 12;
  const channels = ((info >>> 9) & 7) + 1;
  const samples = (info & 15) * 0x100000000 + view.getUint32(22);
  checkSampleSize(samples, channels);
  return rate;
}

const MP3_RATES = [44100, 48000, 32000] as const;

async function mp3Rate(bytes: Uint8Array): Promise<number> {
  const { parseId3v2 } = await import("@audio/decode-mp3/meta");
  const at = parseId3v2(bytes)?.size ?? 0;
  for (let i = at; i + 4 <= bytes.length && i < at + 2048; i++) {
    if (bytes[i] !== 0xff || (bytes[i + 1]! & 0xe0) !== 0xe0) continue;
    const version = (bytes[i + 1]! >> 3) & 0x03;
    const layer = (bytes[i + 1]! >> 1) & 0x03;
    const index = (bytes[i + 2]! >> 2) & 0x03;
    if (version === 1 || layer === 0 || index === 3) continue;
    return MP3_RATES[index]! >> (version === 3 ? 0 : version === 2 ? 1 : 2);
  }
  return 0;
}

export async function containerRate(head: string, bytes: Uint8Array): Promise<number | null> {
  let rate: number;
  if (head === "WAV") rate = waveRate(bytes);
  else if (head === "FLAC") rate = flacRate(bytes);
  else {
    try {
      const load = META_PARSERS[head];
      rate = head === "MP3" ? await mp3Rate(bytes) : load ? ((await load()).parseMeta(bytes)?.sampleRate ?? 0) : 0;
    } catch {
      return null;
    }
  }
  return Number.isInteger(rate) && rate >= SR_MIN && rate <= SR_MAX ? rate : null;
}

export function mixdown(channels: Float32Array[], sr: number): Decoded {
  const samples = channels[0]?.length;
  if (!Number.isInteger(sr) || sr <= 0 || !samples || channels.some(ch => ch.length !== samples))
    throw new Error("Invalid audio stream");
  checkSampleSize(samples, channels.length);
  const pcm = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    let sum = 0;
    for (const channel of channels) {
      const sample = channel[i]!;
      if (Number.isFinite(sample)) sum += sample;
    }
    pcm[i] = sum / channels.length;
  }
  return { pcm, sr };
}

async function decodeNative(data: ArrayBuffer, rate: number | null, signal?: AbortSignal): Promise<Decoded | null> {
  if (typeof OfflineAudioContext === "undefined") return null;
  let buffer: AudioBuffer;
  try {
    const ctx = new OfflineAudioContext(1, 1, rate ?? DECODE_RATE);
    buffer = await ctx.decodeAudioData(data.slice(0));
  } catch {
    signal?.throwIfAborted();
    return null;
  }
  signal?.throwIfAborted();
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  return mixdown(channels, buffer.sampleRate);
}

type DecodeFallback = (bytes: Uint8Array<ArrayBuffer>, head: string) => Promise<Decoded>;

export async function decodeAudioFile(
  data: ArrayBuffer,
  fallback: DecodeFallback,
  signal?: AbortSignal,
): Promise<Decoded> {
  signal?.throwIfAborted();
  if (data.byteLength === 0) throw new Error(t("errEmptyFile"));
  if (data.byteLength > MAX_AUDIO_BYTES) throw new Error(t("errAudioSize"));
  const bytes = new Uint8Array(data);
  const head = sniffAudio(bytes);
  if (head !== "AMR") {
    const rate = await containerRate(head, bytes);
    signal?.throwIfAborted();
    const native = await decodeNative(data, rate, signal);
    if (native) return native;
  }

  signal?.throwIfAborted();
  const decoded = await fallback(bytes, head);
  signal?.throwIfAborted();
  return decoded;
}
