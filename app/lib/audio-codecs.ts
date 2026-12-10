/// <reference lib="es2024.arraybuffer" />

import { AudioDurationError, checkSampleSize, MAX_CHANNEL_SAMPLES, mixInto, type Decoded } from "./audio";
import { t } from "./i18n";
import { inspectWave, waveDecoderHeader } from "./wav";

const DECODERS = {
  amr: () => import("@audio/decode-amr"),
  mp3: () => import("@audio/decode-mp3"),
  wav: () => import("@audio/decode-wav"),
  vorbis: () => import("@audio/decode-vorbis"),
  opus: () => import("@audio/decode-opus"),
  flac: () => import("@audio/decode-flac"),
};

type Engine = keyof typeof DECODERS;

const BY_FORMAT: Record<string, Engine[]> = {
  AMR: ["amr"],
  "OGG/Opus": ["opus"],
  "OGG/Vorbis": ["vorbis"],
  "OGG/FLAC": ["flac"],
  OGG: ["vorbis", "opus", "flac"],
  FLAC: ["flac"],
  MP3: ["mp3"],
  WAV: ["wav"],
};

interface Frame {
  channelData: Float32Array[];
  sampleRate: number;
}

const SAMPLE_BYTES = Float32Array.BYTES_PER_ELEMENT;
const PENDING_BYTES = 8 << 20;
const MAX_OGG_CHANNELS = 16;

function* oggPages(bytes: Uint8Array): Generator<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const continued = new Map<number, number>();
  let pending = 0;
  for (let at = 0; at + 27 <= bytes.length;) {
    if (view.getUint32(at) !== 0x4f676753 || bytes[at + 4] !== 0) break;
    const flags = bytes[at + 5]!;
    const serial = view.getUint32(at + 14, true);
    const body = at + 27 + bytes[at + 26]!;
    if (body > bytes.length) break;
    let end = body;
    let packet = continued.get(serial) ?? 0;
    pending -= packet;
    for (let i = at + 27; i < body; i++) {
      const size = bytes[i]!;
      packet += size;
      if (pending + packet > PENDING_BYTES) throw new Error(t("errAudioFormat"));
      if (size < 255) packet = 0;
      end += size;
    }
    if (end > bytes.length) break;
    if (packet && !(flags & 4)) {
      continued.set(serial, packet);
      pending += packet;
    } else continued.delete(serial);

    if ((flags & 2) && end - body >= 12) {
      const magic = view.getUint32(body);
      const channels = magic === 0x4f707573 ? bytes[body + 9]! : magic === 0x01766f72 ? bytes[body + 11]! : 1;
      if (channels < 1 || channels > MAX_OGG_CHANNELS) throw new Error(t("errAudioFormat"));
    }
    yield bytes.subarray(at, end);
    at = end;
  }
}

function* byteChunks(bytes: Uint8Array, start: number, end: number, size: number): Generator<Uint8Array> {
  for (let at = start; at < end; at += size) yield bytes.subarray(at, Math.min(end, at + size));
}

function flacPayload(bytes: Uint8Array): { header: Uint8Array; start: number } | null {
  if (bytes.length < 42) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x664c6143) return null;
  if ((view.getUint32(4) & 0x7fffffff) !== 34) throw new Error(t("errAudioFormat"));
  for (let at = 4; at + 4 <= bytes.length;) {
    const block = view.getUint32(at);
    at += 4 + (block & 0xffffff);
    if (at > bytes.length) break;
    if (block >>> 31) {
      const header = bytes.slice(0, 42);
      header[4] = 0x80;
      return { header, start: at };
    }
  }
  throw new Error(t("errAudioFormat"));
}

async function decodeStream(bytes: Uint8Array, engine: Engine): Promise<Decoded> {
  const { decoder } = await DECODERS[engine]();
  const wave = engine === "wav" ? inspectWave(bytes) : null;
  if (engine === "wav" && !wave?.frames) throw new Error(t("errAudioFormat"));
  if (wave) checkSampleSize(wave.frames, wave.channels);
  const flac = engine === "flac" ? flacPayload(bytes) : null;
  const decoderState = await decoder();
  try {
    const buffer = new ArrayBuffer((wave?.frames ?? 0) * SAMPLE_BYTES, {
      maxByteLength: MAX_CHANNEL_SAMPLES * SAMPLE_BYTES,
    });
    const output = new Float32Array(buffer);
    let samples = 0;
    let channelSamples = 0;
    let sr = 0;
    const append = ({ channelData, sampleRate }: Frame): void => {
      const length = channelData[0]?.length;
      if (!length) return;
      if (!Number.isInteger(sampleRate) || sampleRate <= 0 || (sr && sr !== sampleRate))
        throw new Error(t("errAudioFormat"));
      channelSamples += length * channelData.length;
      checkSampleSize(channelSamples, 1);
      const size = (samples + length) * SAMPLE_BYTES;
      if (size > buffer.byteLength) buffer.resize(Math.min(buffer.maxByteLength, Math.max(size, buffer.byteLength * 2)));
      mixInto(channelData, output, samples);
      samples += length;
      sr = sampleRate;
    };

    if (wave) decoderState.decode(waveDecoderHeader(bytes, wave));
    if (flac) decoderState.decode(flac.header);
    const chunks = engine === "opus" || engine === "vorbis" || (engine === "flac" && !flac)
      ? oggPages(bytes)
      : byteChunks(bytes, wave?.dataStart ?? flac?.start ?? 0,
        wave ? wave.dataStart + wave.dataSize : bytes.length, wave ? 1 << 18 : flac ? 1 << 10 : 1 << 14);
    let pending = 0;
    for (const chunk of chunks) {
      const before = samples;
      append(decoderState.decode(chunk));
      pending = samples > before ? 0 : pending + chunk.length;
      if (pending > PENDING_BYTES) throw new Error(t("errAudioFormat"));
    }
    if ("flush" in decoderState) append(decoderState.flush());

    if (!samples) throw new Error(t("errAudioFormat"));
    return { pcm: new Float32Array(buffer.transferToFixedLength(samples * SAMPLE_BYTES)), sr };
  } finally {
    decoderState.free();
  }
}

export async function decodeAudioFallback(bytes: Uint8Array, head: string): Promise<Decoded> {
  let cause: unknown;
  for (const engine of BY_FORMAT[head] ?? []) {
    try {
      return await decodeStream(bytes, engine);
    } catch (error) {
      if (error instanceof AudioDurationError) throw error;
      cause = error;
    }
  }

  if (head === "AMR") throw new Error(t("errAudioAmr", { help: t("decodeHelp") }), { cause });
  throw new Error(t("errAudio", {
    head: head ? t("headDetected", { head }) : "",
    help: t("decodeHelp"),
  }), { cause });
}
