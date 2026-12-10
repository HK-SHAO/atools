import type { Bytes, Samples } from "./arrays.ts";

export function wavFile(pcm: Samples, sr: number): Bytes {
  const body = pcm.length * 3;
  const bytes = new Uint8Array(44 + body + (body & 1));
  const view = new DataView(bytes.buffer);
  const tag = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i);
  };

  tag(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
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

  for (let i = 0, at = 44; i < pcm.length; i++, at += 3) {
    const value = Math.max(-0x800000, Math.min(0x7fffff, Math.round(pcm[i]! * 0x800000)));
    bytes[at] = value;
    bytes[at + 1] = value >> 8;
    bytes[at + 2] = value >> 16;
  }
  return bytes;
}
