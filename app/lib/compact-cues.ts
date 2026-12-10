import type { Bytes } from "./arrays.ts";
import { crc32, inflate, zlib } from "./png.ts";

export const CUES_PER_FRAME = 2;
export const CUE_BYTES = 3;
export const CUE_FRAME_BYTES = CUES_PER_FRAME * CUE_BYTES;
const BIN_MASK = 0x0fff;
const LEFT = 0x10;
const RIGHT = 0x20;

export const cueBin = (data: Uint8Array, at: number): number =>
  ((data[at]! | (data[at + 1]! << 8)) & BIN_MASK) - 1;

function opposite(re: Float64Array, im: Float64Array, bin: number, other: number): boolean {
  const dot = re[bin]! * re[other]! + im[bin]! * im[other]!;
  const a = re[bin]! ** 2 + im[bin]! ** 2;
  const b = re[other]! ** 2 + im[other]! ** 2;
  return dot < 0 && dot * dot >= 0.75 * a * b;
}

function store(data: Bytes, at: number, bin: number, bins: number, re: Float64Array, im: Float64Array): void {
  const left = bin > 1 && opposite(re, im, bin, bin - 1) ? LEFT : 0;
  const right = bin + 2 < bins && opposite(re, im, bin, bin + 1) ? RIGHT : 0;
  data[at] = bin + 1;
  data[at + 1] = ((bin + 1) >>> 8) | left | right;
  data[at + 2] = Math.round(Math.atan2(im[bin]!, re[bin]!) * (256 / (2 * Math.PI)));
}

function lobePower(re: Float64Array, im: Float64Array, bin: number, bins: number): number {
  let power = 0;
  for (let k = Math.max(0, bin - 1); k < Math.min(bins, bin + 2); k++)
    power += re[k]! ** 2 + im[k]! ** 2;
  return power;
}

export function captureCues(
  data: Bytes,
  frame: number,
  re: Float64Array,
  im: Float64Array,
  magnitudes: Uint16Array,
  bins: number,
  peakRange: number,
  totalPower: number,
): void {
  const base = frame * bins;
  let first = -1;
  let second = -1;
  let top = 0;
  let runner = 0;
  for (let b = 0; b < bins; b++) {
    const value = magnitudes[base + b]!;
    if (value <= runner ||
      (b > 0 && value <= magnitudes[base + b - 1]!) ||
      (b + 1 < bins && value < magnitudes[base + b + 1]!)) continue;
    if (value > top) {
      if (b - first >= 3 && first >= 0) {
        second = first;
        runner = top;
      }
      first = b;
      top = value;
    } else if (b - first >= 3) {
      second = b;
      runner = value;
    }
  }
  if (first < 0) return;
  if (second >= 0 && top - runner > peakRange) second = -1;
  const peakPower = lobePower(re, im, first, bins) + (second >= 0 ? lobePower(re, im, second, bins) : 0);
  if (peakPower < 0.18 * totalPower) return;
  const at = frame * CUE_FRAME_BYTES;
  store(data, at, first, bins, re, im);
  if (second >= 0) store(data, at + CUE_BYTES, second, bins, re, im);
}

export function filterCues(data: Bytes, levels: Uint8Array, bins: number): boolean {
  let any = false;
  for (let at = 0; at < data.length; at += CUE_BYTES) {
    const b = cueBin(data, at);
    if (b < 0) continue;
    if (levels[Math.floor(at / CUE_FRAME_BYTES) * bins + b]) any = true;
    else data.fill(0, at, at + CUE_BYTES);
  }
  return any;
}

let angleTable: { cos: Float64Array; sin: Float64Array } | undefined;

export function cueAngles() {
  return angleTable ??= {
    cos: Float64Array.from({ length: 256 }, (_, i) => Math.cos(i * (2 * Math.PI / 256))),
    sin: Float64Array.from({ length: 256 }, (_, i) => Math.sin(i * (2 * Math.PI / 256))),
  };
}

export function projectCues(
  data: Uint8Array,
  frame: number,
  bins: number,
  levels: Uint8Array,
  magnitude: Float64Array,
  re: Float64Array,
  im: Float64Array,
): void {
  const table = cueAngles();
  const start = frame * CUE_FRAME_BYTES;
  const base = frame * bins;
  for (let i = start; i < start + CUE_FRAME_BYTES; i += CUE_BYTES) {
    const bin = cueBin(data, i);
    if (bin < 0) continue;
    const angle = data[i + 2]!;
    const c = table.cos[angle]!;
    const s = table.sin[angle]!;
    const amplitude = Math.hypot(re[bin]!, im[bin]!);
    re[bin] = c * amplitude;
    im[bin] = s * amplitude;

    const floor = magnitude[levels[base + bin]!]! * 0.18;
    const flags = data[i + 1]!;
    for (let b = Math.max(1, bin - 1); b < Math.min(bins - 1, bin + 2); b++) {
      if (b === bin || !(flags & (b < bin ? LEFT : RIGHT)) ||
        !levels[base + b] || magnitude[levels[base + b]!]! < floor) continue;
      const r = re[b]!;
      const z = im[b]!;
      const a = Math.hypot(r, z);
      const x = 0.45 * r - 0.55 * a * c;
      const y = 0.45 * z - 0.55 * a * s;
      const length = Math.hypot(x, y);
      if (length > 0) {
        re[b] = a * (x / length);
        im[b] = a * (y / length);
      }
    }
  }
}

export function predictCues(input: Bytes, inverse = false): Bytes {
  const output = new Uint8Array(input.length);
  const frames = input.length / CUE_FRAME_BYTES;
  for (let lane = 0; lane < CUES_PER_FRAME; lane++) {
    const offset = lane * frames * CUE_BYTES;
    let previousBin = 0;
    let previousAngle = 0;
    let previousStep = 0;
    for (let frame = 0; frame < frames; frame++) {
      const at = frame * CUE_FRAME_BYTES + lane * CUE_BYTES;
      const lo = offset + frame;
      const hi = lo + frames;
      const phase = hi + frames;
      const word = inverse ? (input[lo]! | (input[hi]! << 8)) : (input[at]! | (input[at + 1]! << 8));
      const bin = word & BIN_MASK;
      const continued = bin !== 0 && bin === previousBin;
      const prediction = continued ? previousAngle + previousStep : 0;
      const angle = inverse ? (input[phase]! + prediction) & 255 : input[at + 2]!;
      if (inverse) {
        output[at] = word;
        output[at + 1] = word >>> 8;
        output[at + 2] = angle;
      } else {
        output[lo] = word;
        output[hi] = word >>> 8;
        output[phase] = angle - prediction;
      }
      previousStep = continued ? (angle - previousAngle) & 255 : 0;
      previousAngle = angle;
      previousBin = bin;
    }
  }
  return output;
}

const HEADER_BYTES = 5;
const FORMAT = 1;

function cueChecksum(levels: Uint8Array, meta: string): number {
  const info = new TextEncoder().encode(meta);
  return crc32(levels, 0, levels.length, crc32(info, 0, info.length));
}

export async function writeCues(data: Bytes, levels: Uint8Array, meta: string): Promise<Bytes> {
  const deflated = await zlib(predictCues(data));
  const result = new Uint8Array(HEADER_BYTES + deflated.length);
  result[0] = FORMAT;
  new DataView(result.buffer).setUint32(1, cueChecksum(levels, meta));
  result.set(deflated, HEADER_BYTES);
  return result;
}

export async function readCues(
  payload: Uint8Array,
  levels: Uint8Array,
  meta: string,
  frames: number,
  bins: number,
): Promise<Bytes | undefined> {
  if (payload.length <= HEADER_BYTES || payload[0] !== FORMAT) return;
  const header = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (header.getUint32(1) !== cueChecksum(levels, meta)) return;
  const raw = await inflate([payload.subarray(HEADER_BYTES)], frames * CUE_FRAME_BYTES);
  if (!raw) return;
  const data = predictCues(raw, true);
  let any = false;
  for (let f = 0; f < frames; f++) {
    const at = f * CUE_FRAME_BYTES;
    const first = cueBin(data, at);
    const second = cueBin(data, at + CUE_BYTES);
    if (first >= bins || second >= bins ||
      (first >= 0 && !levels[f * bins + first]) || (second >= 0 && !levels[f * bins + second]) ||
      (first >= 0 && second >= 0 && Math.abs(first - second) < 3))
      return;
    any ||= first >= 0 || second >= 0;
  }
  return any ? data : undefined;
}
