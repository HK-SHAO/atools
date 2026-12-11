/// <reference lib="es2024.arraybuffer" />

import { ADTS, AudioSample, AudioSampleSink, CustomSource, EncodedPacketSink, Input, MATROSKA, MP4, QTFF, WEBM, type InputAudioTrack } from "mediabunny";
import { AudioDurationError, checkSampleSize, MAX_AUDIO_BYTES, MAX_CHANNEL_SAMPLES, MAX_MEDIA_BYTES, type Decoded } from "./audio.ts";
import { t } from "./i18n.ts";

const SAMPLE_BYTES = Float32Array.BYTES_PER_ELEMENT;
const ALAC_BLOCK = 16_384;

interface Interval {
  start?: number;
  end: number | null;
}

async function readAlac(file: Blob): Promise<Decoded | null> {
  if (file.size > MAX_AUDIO_BYTES) return null;
  const { openTrack, decodeTrack, closeTrack } = await import("@mgz-dev/alac");
  const track = openTrack(new Uint8Array(await file.arrayBuffer()));
  if (!track) return null;
  try {
    const { sampleRate: sr, samples, channels, bits, bytesPerSample } = track;
    checkSampleSize(samples, channels);
    const pcm = new Float32Array(samples);
    const scale = channels * (bits === 16 ? 0x8000 : 0x800000);
    for (let at = 0; at < samples; at += ALAC_BLOCK) {
      const count = Math.min(ALAC_BLOCK, samples - at);
      const block = decodeTrack(track, at, count);
      if (block.length !== count * bytesPerSample) throw new Error(t("errMediaCodec"));
      const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
      for (let i = 0, byte = 0; i < count; i++) {
        let sum = 0;
        for (let channel = 0; channel < channels; channel++) {
          const low = view.getUint16(byte, true);
          if (bits === 16) {
            sum += low << 16 >> 16;
            byte += 2;
          } else {
            sum += (low | view.getInt8(byte + 2) << 16);
            byte += 3;
          }
        }
        pcm[at + i] = sum / scale;
      }
    }
    return samples ? { pcm, sr } : null;
  } finally {
    closeTrack(track);
  }
}

async function* aacSamples(track: InputAudioTrack): AsyncGenerator<AudioSample> {
  const config = await track.getDecoderConfig();
  const description = config?.description;
  const audioSpecificConfig = !description ? undefined : ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description);
  const { AACDecoder } = await import("@wasm-audio-decoders/aac");
  const decoder = new AACDecoder({ audioSpecificConfig });
  await decoder.ready;
  try {
    for await (const { data, timestamp } of new EncodedPacketSink(track).packets()) {
      const { channelData, sampleRate, samplesDecoded } = await decoder.decodeFrames([data]);
      if (samplesDecoded === 0) continue;
      const channels = channelData.length;
      const planar = new Float32Array(channels * samplesDecoded);
      for (let i = 0; i < channels; i++) planar.set(channelData[i]!, i * samplesDecoded);
      yield new AudioSample({ data: planar, format: "f32-planar", numberOfChannels: channels, sampleRate, timestamp });
    }
  } finally {
    decoder.free();
  }
}

async function readTrack(samples: AsyncIterable<AudioSample>, interval: Interval): Promise<Decoded | null> {
  const buffer = new ArrayBuffer(0, { maxByteLength: MAX_CHANNEL_SAMPLES * SAMPLE_BYTES });
  const output = new Float32Array(buffer);
  let scratch = new Float32Array(0);
  let frames = 0;
  let channelSamples = 0;
  let sr = 0;
  let start = interval.start;
  const { end } = interval;

  for await (const sample of samples) {
    try {
      const { numberOfChannels: channels, numberOfFrames, sampleRate, timestamp } = sample;
      if (numberOfFrames === 0) continue;
      if (!Number.isFinite(timestamp) || !Number.isInteger(sampleRate) || sampleRate <= 0 || (sr && sr !== sampleRate))
        throw new Error(t("errMediaCodec"));
      if (end !== null && timestamp >= end) break;
      sr = sampleRate;
      channelSamples += numberOfFrames * channels;
      checkSampleSize(channelSamples, 1);
      start ??= Math.max(0, timestamp);
      const position = Math.round((timestamp - start) * sr);
      const contiguous = position >= 0 && Math.abs(position - frames) <= sr * 0.002;
      const frameOffset = contiguous ? 0 : Math.max(0, frames - position);
      const length = end === null ? numberOfFrames : Math.min(numberOfFrames, Math.round((end - timestamp) * sr));
      const frameCount = length - frameOffset;
      if (frameCount <= 0) continue;
      const offset = contiguous ? frames : Math.max(frames, position);
      const next = offset + frameCount;
      checkSampleSize(next, 1);
      const bytes = next * SAMPLE_BYTES;
      if (bytes > buffer.byteLength) buffer.resize(Math.min(buffer.maxByteLength, Math.max(bytes, buffer.byteLength * 2)));

      const target = output.subarray(offset, next);
      const copy = { planeIndex: 0, format: "f32-planar" as const, frameOffset, frameCount };
      sample.copyTo(target, copy);
      for (let i = 0; i < frameCount; i++) target[i] = Number.isFinite(target[i]) ? target[i]! / channels : 0;
      if (channels > 1) {
        if (scratch.length < frameCount) scratch = new Float32Array(frameCount);
        for (let planeIndex = 1; planeIndex < channels; planeIndex++) {
          copy.planeIndex = planeIndex;
          sample.copyTo(scratch, copy);
          for (let i = 0; i < frameCount; i++) if (Number.isFinite(scratch[i])) target[i] = target[i]! + scratch[i]! / channels;
        }
      }
      frames = next;
    } finally {
      sample.close();
    }
  }
  return frames ? { pcm: new Float32Array(buffer.transferToFixedLength(frames * SAMPLE_BYTES)), sr } : null;
}

async function tryDecode(decode: () => Promise<Decoded | null>): Promise<Decoded | null> {
  try {
    return await decode();
  } catch (error) {
    if (error instanceof AudioDurationError) throw error;
    return null;
  }
}

async function intervalOf(input: Input, track: InputAudioTrack, aac: boolean): Promise<Interval> {
  const format = await input.getFormat();
  if (format !== MP4 && format !== QTFF) return { end: null };
  const end = await track.getDurationFromMetadata();
  if (!end || !Number.isFinite(end) || end <= 0) return { end: null };
  if (!aac) return { end };

  const tag = (await input.getMetadataTags()).raw?.iTunSMPB;
  const fields = typeof tag === "string" ? /^\s*[\da-f]{8}\s+([\da-f]{8})\s+([\da-f]{8})\s+([\da-f]{16})(?:\s|$)/i.exec(tag) : null;
  if (!fields) return { end };
  const delay = Number.parseInt(fields[1]!, 16);
  const padding = Number.parseInt(fields[2]!, 16);
  const samples = Number.parseInt(fields[3]!, 16);
  const total = delay + samples + padding;
  if (samples <= 0 || !Number.isSafeInteger(total)) return { end };
  const sr = await track.getSampleRate();
  const first = await track.getFirstTimestamp();
  const encoded = (end - first) * sr;
  const scale = Math.round(encoded / total);
  if ((scale !== 1 && scale !== 2) || Math.abs(encoded - total * scale) > 1) return { end };
  const start = first + delay * scale / sr;
  return { start, end: start + samples * scale / sr };
}

export async function readMedia(file: Blob): Promise<Decoded | null> {
  if (file.size > MAX_MEDIA_BYTES) throw new Error(t("errMediaSize"));
  const source = new CustomSource({
    getSize: () => file.size,
    prefetchProfile: "fileSystem",
    async read(start, end) {
      if (end - start > MAX_AUDIO_BYTES) throw new Error(t("errMediaSize"));
      return new Uint8Array(await file.slice(start, end).arrayBuffer());
    },
  });
  const input = new Input({ formats: [MP4, QTFF, WEBM, MATROSKA, ADTS], source });
  try {
    const track = await input.getPrimaryAudioTrack().catch(() => undefined);
    if (track === undefined) return null;
    if (!track) throw new Error(t("errNoAudioTrack"));
    return await tryDecode(async () => {
      if (await track.getInternalCodecId() === "alac") return readAlac(file);
      const aac = await track.getCodec() === "aac";
      const interval = await intervalOf(input, track, aac);
      if (await track.canDecode()) {
        const audio = await tryDecode(() => readTrack(new AudioSampleSink(track).samples(), interval));
        if (audio) return audio;
      }
      return aac ? readTrack(aacSamples(track), interval) : null;
    });
  } finally {
    input.dispose();
  }
}
