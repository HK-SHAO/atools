import type { Samples } from "./arrays";

export const resampledLength = (n: number, from: number, to: number): number =>
  Math.max(1, Math.round((n * to) / from));

const PHASE_TABLE_BYTES = 4 << 20;

function gcd(a: number, b: number): number {
  while (b) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a;
}

function sinc(d: number, cutoff: number): number {
  return d === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * d) / (Math.PI * d);
}

export function resample(x: Samples, from: number, to: number, cutoffHz = 0): Samples {
  if (x.length === 0 || (from === to && cutoffHz <= 0)) return x.slice();
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < 1)
    throw new RangeError("Sample rates must be positive integers");

  const out = new Float32Array(resampledLength(x.length, from, to));
  const nyquist = 0.5 * Math.min(1, to / from);
  const cutoff = Math.min(nyquist, cutoffHz > 0 ? cutoffHz / from : nyquist) * 0.92;
  const half = Math.min(64, Math.max(3, Math.round(2 / Math.max(cutoff, 1e-5))));
  const width = half * 2;
  const period = to / gcd(from, to);
  const capacity = Math.min(1 << 14, Math.floor(PHASE_TABLE_BYTES / (8 * (width + 1))));
  const exactRows = Math.min(period, out.length);
  const rows = Math.min(exactRows, capacity);
  const table = new Float64Array(rows * width);
  const sums = new Float64Array(rows);

  function populate(row: number, offset: number, fraction: number): number {
    let sum = 0;
    for (let i = 0; i < width; i++) {
      const d = i + 1 - half - fraction;
      const angle = Math.PI * (d / (half + 0.5));
      const tap = sinc(d, cutoff) * (0.42 + 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle));
      table[offset + i] = tap;
      sum += tap;
    }
    return (sums[row] = sum);
  }

  if (exactRows <= capacity) {
    for (let j = 0; j < out.length; j++) {
      const position = j * from;
      const center = Math.floor(position / to);
      const first = center + 1 - half;
      const row = j % period;
      const offset = row * width;
      let sum = sums[row] || populate(row, offset, (position - center * to) / to);
      let acc = 0;
      if (first >= 0 && first + width <= x.length) {
        for (let i = 0; i < width; i++) acc += x[first + i]! * table[offset + i]!;
      } else {
        sum = 0;
        for (let i = Math.max(0, -first), end = Math.min(width, x.length - first); i < end; i++) {
          const tap = table[offset + i]!;
          acc += x[first + i]! * tap;
          sum += tap;
        }
      }
      out[j] = sum !== 0 ? acc / sum : 0;
    }
    return out;
  }

  const divisions = rows - 3;
  for (let j = 0; j < out.length; j++) {
    const position = j * from;
    const center = Math.floor(position / to);
    const first = center + 1 - half;
    const phase = (position - center * to) * divisions / to;
    const node = Math.round(phase);
    const t = phase - node;
    const leftWeight = 0.5 * t * (t - 1);
    const middleWeight = 1 - t * t;
    const rightWeight = 0.5 * t * (t + 1);
    const left = node * width;
    const middle = left + width;
    const right = middle + width;
    const leftSum = sums[node] || populate(node, left, (node - 1) / divisions);
    const middleSum = sums[node + 1] || populate(node + 1, middle, node / divisions);
    const rightSum = sums[node + 2] || populate(node + 2, right, (node + 1) / divisions);
    let sum = leftWeight * leftSum + middleWeight * middleSum + rightWeight * rightSum;
    let acc = 0;
    if (first >= 0 && first + width <= x.length) {
      for (let i = 0; i < width; i++)
        acc += x[first + i]! * (leftWeight * table[left + i]! + middleWeight * table[middle + i]! + rightWeight * table[right + i]!);
    } else {
      sum = 0;
      for (let i = Math.max(0, -first), end = Math.min(width, x.length - first); i < end; i++) {
        const tap = leftWeight * table[left + i]! + middleWeight * table[middle + i]! + rightWeight * table[right + i]!;
        acc += x[first + i]! * tap;
        sum += tap;
      }
    }
    out[j] = sum !== 0 ? acc / sum : 0;
  }

  return out;
}

export function sampleRange(count: number, sr: number, start: number, end: number): [number, number] {
  const a = start >= count / sr ? count : Math.max(0, Math.floor(start * sr));
  const b = end > 0 ? (end <= start ? a : Math.min(count, Math.ceil(end * sr))) : count;
  return [a, b];
}

export function slice(pcm: Samples, sr: number, start: number, end: number): Samples {
  const [a, b] = sampleRange(pcm.length, sr, start, end);
  if (a === 0 && b === pcm.length) return pcm;
  return pcm.slice(a, b) as Samples;
}
