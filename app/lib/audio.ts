import type { Samples } from "./arrays";
import { t } from "./i18n";
import { SR_MAX, SR_MIN } from "./params";
import { inspectWave } from "./wav";

export interface Decoded {
  pcm: Samples;
  sr: number;
}

export const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
export const MAX_MEDIA_BYTES = 1024 * 1024 * 1024;

export function isMediaContainer(head: string, name: string): boolean {
  return head === "M4A/MP4" || head === "3GP" || head === "WebM/MKV" || head === "AAC/ADTS" ||
    (!head && /\.(m4a|m4b|mp4|m4v|mov|3gp|webm|mkv)$/i.test(name));
}

function id3PayloadOffset(bytes: Uint8Array): number | null {
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null;
  const [a, b, c, d] = [bytes[6]!, bytes[7]!, bytes[8]!, bytes[9]!];
  if ((a | b | c | d) & 0x80) return null;
  const length = (a << 21) | (b << 14) | (c << 7) | d;
  const footer = bytes[3] === 4 && (bytes[5]! & 0x10) ? 10 : 0;
  return 10 + length + footer;
}

const adtsAt = (bytes: Uint8Array, at: number): boolean =>
  bytes[at] === 0xff && (bytes[at + 1]! & 0xf6) === 0xf0;

export async function sniffFileAudio(file: Blob, head: Uint8Array): Promise<string> {
  const offset = id3PayloadOffset(head);
  if (offset !== null && offset + 2 > head.length && offset + 2 <= file.size) {
    const sync = new Uint8Array(await file.slice(offset, offset + 2).arrayBuffer());
    if (adtsAt(sync, 0)) return "AAC/ADTS";
  }
  return sniffAudio(head);
}

export function sniffAudio(b: Uint8Array): string {
  const ascii = (at: number, len: number): string =>
    String.fromCharCode(...b.subarray(at, at + len));
  if (b.length >= 12 && ascii(4, 4) === "ftyp") {
    return ascii(8, 3) === "3gp" ? "3GP" : "M4A/MP4";
  }
  if (ascii(0, 5) === "#!AMR") return "AMR";
  if (ascii(1, 9) === "#!SILK_V3" || ascii(0, 9) === "#!SILK_V3") return "SILK";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "WebM/MKV";
  if (ascii(0, 4) === "OggS") {
    const start = 27 + (b[26] ?? 0);
    if (b[26] && ascii(start, 8) === "OpusHead") return "OGG/Opus";
    if (b[26] && ascii(start, 7) === "\x01vorbis") return "OGG/Vorbis";
    if (b[26] && ascii(start, 5) === "\x7fFLAC") return "OGG/FLAC";
    return "OGG";
  }
  if (ascii(0, 4) === "fLaC") return "FLAC";
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WAVE") return "WAV";
  if (ascii(0, 3) === "ID3") {
    const offset = id3PayloadOffset(b);
    return offset !== null && adtsAt(b, offset) ? "AAC/ADTS" : "MP3";
  }
  if (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)
    return (b[1]! & 0x06) === 0 ? "AAC/ADTS" : "MP3";
  return "";
}

const DECODE_RATE = 48000;
export const MAX_CHANNEL_SAMPLES = 32_000_000;
const STREAMING = new Set(["AMR", "MP3", "FLAC", "OGG/Opus", "OGG/Vorbis", "OGG/FLAC"]);

export class AudioDurationError extends Error {
  constructor() {
    super(t("errAudioDuration"));
  }
}

export function checkSampleSize(samples: number, channels: number): void {
  if (samples * channels > MAX_CHANNEL_SAMPLES) throw new AudioDurationError();
}

function checkFlacSize(bytes: Uint8Array): void {
  if (bytes.length < 42) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if ((view.getUint32(4) & 0x7fffffff) !== 34) return;
  const info = view.getUint32(18);
  const channels = ((info >>> 9) & 7) + 1;
  const samples = (info & 15) * 0x100000000 + view.getUint32(22);
  checkSampleSize(samples, channels);
}

export function mixInto(channels: Float32Array[], pcm: Samples, offset = 0): void {
  const samples = channels[0]?.length;
  if (!samples || offset + samples > pcm.length || channels.some(ch => ch.length !== samples))
    throw new Error("Invalid audio stream");
  for (let i = 0; i < samples; i++) {
    let sum = 0;
    for (const channel of channels) {
      const sample = channel[i]!;
      if (Number.isFinite(sample)) sum += sample;
    }
    pcm[offset + i] = sum / channels.length;
  }
}

export function mixdown(channels: Float32Array[], sr: number): Decoded {
  if (!Number.isInteger(sr) || sr <= 0) throw new Error("Invalid audio stream");
  const length = channels[0]?.length ?? 0;
  checkSampleSize(length, channels.length);
  const pcm = new Float32Array(length);
  mixInto(channels, pcm);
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
  if (head === "FLAC") checkFlacSize(bytes);
  const wave = head === "WAV" ? inspectWave(bytes) : null;
  if (wave) checkSampleSize(wave.frames, wave.channels);
  if (!STREAMING.has(head) && (!wave || (wave.rate >= SR_MIN && wave.rate <= SR_MAX))) {
    const native = await decodeNative(data, wave?.rate ?? null, signal);
    if (native) return native;
  }

  signal?.throwIfAborted();
  const decoded = await fallback(bytes, head);
  signal?.throwIfAborted();
  return decoded;
}
