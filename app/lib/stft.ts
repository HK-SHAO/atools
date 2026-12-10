import type { Samples } from "./arrays";
import { fftBuffers, mustKernel, openSlot, planOf, realIfft, type Dsp, type Plan, type Slot } from "./dsp.ts";

export class Frames {
  readonly bins: number;
  readonly size: number;
  private readonly dsp: Dsp;
  private readonly slot: Slot;
  private readonly plan: Plan;
  private views?: { re: Float64Array; im: Float64Array; window: Float64Array };
  private closed = false;

  constructor(size: number) {
    this.size = size;
    this.dsp = mustKernel();
    this.slot = openSlot(this.dsp, size);
    this.plan = planOf(this.dsp, size);
    this.bins = size / 2 + 1;
  }

  private workspace() {
    if (this.closed) throw new Error("This frame's work area has already been returned to the kernel");
    const views = this.views;
    if (views?.re.buffer === this.dsp.kernel.memory.buffer) return views;
    return this.views = { ...fftBuffers(this.slot), window: this.plan.hann() };
  }

  data(): { re: Float64Array; im: Float64Array } {
    return this.workspace();
  }

  analyse(x: Float32Array | Float64Array, start: number): void {
    const { re, im, window } = this.workspace();
    const first = Math.min(this.size, Math.max(0, -start));
    const end = Math.max(first, Math.min(this.size, x.length - start));
    if (first > 0) re.fill(0, 0, first);
    for (let m = first; m < end; m++) {
      re[m] = x[start + m]! * window[m]!;
    }
    if (end < this.size) re.fill(0, end);
    im.fill(0);
    this.dsp.kernel.dsp_fft(this.slot.id);
  }

  add(
    acc: Float32Array | Float64Array,
    start: number,
    bins = this.bins,
    writtenUntil = acc.length,
  ): void {
    const first = Math.max(0, -start);
    const available = Math.min(this.size, acc.length - start);
    if (available <= first) return;
    realIfft(this.dsp, this.slot, bins);
    const { re, window } = this.workspace();
    const overlap = Math.max(first, Math.min(available, writtenUntil - start));
    for (let m = first; m < overlap; m++) acc[start + m] = acc[start + m]! + re[m]! * window[m]!;
    for (let m = overlap; m < available; m++) acc[start + m] = re[m]! * window[m]!;
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.views = undefined;
      this.slot.close();
    }
  }
}

export const hannOf = (dsp: Dsp, win: number): Float64Array => planOf(dsp, win).hann();

export function padOf(x: ArrayLike<number>, win: number): Float64Array {
  const half = win / 2;
  const out = new Float64Array(x.length + win);
  for (let i = 0; i < x.length; i++) out[half + i] = x[i]!;
  return out;
}

export function overlapGain(
  win: number,
  hop: number,
  frames: number,
  padded: number,
  minCoverage = 0.05,
): (sample: number) => number {
  const hann = hannOf(mustKernel(), win);
  const prefix = new Float64Array(win);
  for (let i = 0; i < win; i++) {
    prefix[i] = hann[i]! ** 2 + (i >= hop ? prefix[i - hop]! : 0);
  }
  const firstEnd = Math.min(win - 1, padded);
  const lastStart = Math.min(Math.max(firstEnd, frames * hop), padded);
  const lastEnd = Math.min((frames - 1) * hop + win, padded);

  let peak = 0;
  const make = (offset: number, length: number): Float64Array => {
    const sums = new Float64Array(length);
    for (let i = 0; i < length; i++) {
      const sample = offset + i;
      const first = sample - Math.min(frames - 1, Math.floor(sample / hop)) * hop;
      const last = sample - Math.max(0, Math.ceil((sample - win + 1) / hop)) * hop;
      if (first > last) continue;
      const sum = prefix[last]! - (first >= hop ? prefix[first - hop]! : 0);
      sums[i] = sum;
      peak = Math.max(peak, sum);
    }
    return sums;
  };
  const first = make(0, firstEnd);
  const middle = make(firstEnd, Math.min(hop, lastStart - firstEnd));
  const last = make(lastStart, Math.max(0, lastEnd - lastStart));
  const floor = peak * minCoverage;
  for (const sums of [first, middle, last]) {
    for (let i = 0; i < sums.length; i++) {
      const value = sums[i]!;
      sums[i] = value > floor ? 1 / value : 0;
    }
  }

  return sample => {
    if (sample < firstEnd) return first[sample] ?? 0;
    if (sample < lastStart) return middle[(sample - firstEnd) % hop]!;
    return last[sample - lastStart] ?? 0;
  };
}

export function uncovered(
  acc: Float64Array,
  gain: ReturnType<typeof overlapGain>,
  off: number,
  len: number,
): Samples {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = acc[off + i]! * gain(off + i);
  return out;
}
