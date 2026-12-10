import type { Bytes, Samples } from "./arrays.ts";
import { t } from "./i18n.ts";
import { yieldTask } from "./yield-task.ts";

interface Wave {
  rate: number;
  channels: number;
  formatStart: number;
  formatSize: number;
  frames: number;
  dataStart: number;
  dataSize: number;
}

export function inspectWave(bytes: Uint8Array): Wave | null {
  if (bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return null;
  let wave: Wave | null = null;
  let align = 0;
  let samplesPerBlock = 1;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = view.getUint32(offset);
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (id === 0x666d7420 && length >= 16 && start + length <= bytes.length) {
      let format = view.getUint16(start, true);
      if (format === 0xfffe && length >= 40) format = view.getUint16(start + 24, true);
      const channels = view.getUint16(start + 2, true);
      const rate = view.getUint32(start + 4, true);
      align = view.getUint16(start + 12, true);
      samplesPerBlock = 1;
      const bits = view.getUint16(start + 14, true);
      if (channels < 1 || channels > 32 || align < 1) throw new Error(t("errAudioFormat"));
      if (format === 2 || format === 17) {
        const overhead = (format === 2 ? 7 : 4) * channels;
        const maximum = Math.floor((align - overhead) * 2 / channels) + (format === 2 ? 2 : 1);
        const extension = length >= 20 && view.getUint16(start + 16, true) >= 2;
        samplesPerBlock = (extension ? view.getUint16(start + 18, true) : 0) || maximum;
        if (align < overhead || samplesPerBlock < 1 || samplesPerBlock > maximum)
          throw new Error(t("errAudioFormat"));
      } else if (format === 1 || format === 3 || format === 6 || format === 7) {
        if (align !== channels * Math.max(1, Math.ceil(bits / 8))) throw new Error(t("errAudioFormat"));
      }
      wave = { rate, channels, formatStart: start, formatSize: length, frames: 0, dataStart: 0, dataSize: 0 };
    }
    if (id === 0x64617461 && wave) {
      const body = bytes.length - start;
      const dataSize = length === 0 ? body : Math.min(length, body);
      return { ...wave, dataStart: start, dataSize, frames: Math.floor(dataSize / align) * samplesPerBlock };
    }
    offset = start + length + (length & 1);
  }
  return wave;
}

export function waveDecoderHeader(bytes: Uint8Array, wave: Wave): Bytes {
  const formatSize = Math.min(wave.formatSize, 18 + 0xffff);
  const aligned = formatSize + (formatSize & 1);
  const dataOffset = 20 + aligned;
  const header = new Uint8Array(dataOffset + 8);
  const view = new DataView(header.buffer);
  header.set(bytes.subarray(0, 12));
  header.set(bytes.subarray(wave.formatStart - 8, wave.formatStart + formatSize), 12);
  header.set(bytes.subarray(wave.dataStart - 8, wave.dataStart), dataOffset);
  view.setUint32(4, header.length - 8 + wave.dataSize + (wave.dataSize & 1), true);
  view.setUint32(16, aligned, true);
  view.setUint32(dataOffset + 4, wave.dataSize, true);
  return header;
}

const BLOCK_SAMPLES = 1 << 18;

export async function wavFile(pcm: Samples, sr: number, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const body = pcm.length * 3;
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const tag = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) header[at + i] = s.charCodeAt(i);
  };

  tag(0, "RIFF");
  view.setUint32(4, header.length - 8 + body + (body & 1), true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * 3, true);
  view.setUint16(32, 3, true);
  view.setUint16(34, 24, true);
  tag(36, "data");
  view.setUint32(40, body, true);

  const parts: BlobPart[] = [header];
  const bytes = new Uint8Array(Math.min(BLOCK_SAMPLES, pcm.length) * 3);
  for (let start = 0; start < pcm.length; start += BLOCK_SAMPLES) {
    const end = Math.min(start + BLOCK_SAMPLES, pcm.length);
    for (let i = start, at = 0; i < end; i++, at += 3) {
      const value = Math.max(-0x800000, Math.min(0x7fffff, Math.round(pcm[i]! * 0x800000)));
      bytes[at] = value;
      bytes[at + 1] = value >> 8;
      bytes[at + 2] = value >> 16;
    }
    if (end === pcm.length) {
      parts.push(bytes.subarray(0, (end - start) * 3));
    } else {
      parts.push(new Blob([bytes]));
      await yieldTask(signal);
      signal?.throwIfAborted();
    }
  }
  if (body & 1) parts.push(Uint8Array.of(0));
  return new Blob(parts, { type: "audio/wav" });
}
