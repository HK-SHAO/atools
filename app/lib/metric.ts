import type { Samples } from "./arrays";
import { fftBuffers, mustKernel, openSlot, realIfft } from "./dsp.ts";
import { Frames } from "./stft.ts";

const MAX_LAG = 2048;
const METRIC_WINDOW = 1024;
const METRIC_HOP = 256;

function correlation(dot: number, a: number, b: number): number {
  return a > 0 && b > 0 ? dot / (Math.sqrt(a) * Math.sqrt(b)) : 0;
}

function compareAt(a: Samples, b: Samples, n: number, lag: number): { corr: number; snr: number } {
  let sa = 0;
  let sb = 0;
  let sab = 0;
  let se = 0;
  const end = Math.min(n, n - lag);
  for (let i = Math.max(0, -lag); i < end; i++) {
    const x = a[i]!;
    const y = b[i + lag]!;
    const d = x - y;
    sa += x * x;
    sb += y * y;
    sab += x * y;
    se += d * d;
  }
  return {
    corr: correlation(sab, sa, sb),
    snr: 10 * Math.log10(Math.max(sa, 1e-30) / Math.max(se, 1e-30)),
  };
}

function edges(pcm: Samples, n: number, span: number) {
  let middle = 0;
  for (let i = span; i < n - span; i++) middle += pcm[i]! ** 2;
  const left = new Float64Array(span + 1);
  const right = new Float64Array(span + 1);
  for (let i = 0; i < span; i++) {
    left[i + 1] = left[i]! + pcm[span - i - 1]! ** 2;
    right[i + 1] = right[i]! + pcm[n - span + i]! ** 2;
  }
  return { middle, left, right };
}

function cross(a: Samples, b: Samples, n: number, span: number): Float64Array {
  const win = Math.max(256, 2 ** Math.ceil(Math.log2(2 * span)));
  const bins = win / 2 + 1;
  const stride = win - span; // Leave room for the lag so these correlations never wrap.
  const dsp = mustKernel();
  const slot = openSlot(dsp, win);
  try {
    const { re, im } = fftBuffers(slot);
    const xr = new Float64Array(bins);
    const xi = new Float64Array(bins);
    const sumRe = new Float64Array(bins);
    const sumIm = new Float64Array(bins);

    for (let at = 0; at < n; at += stride) {
      const left = a.subarray(at, Math.min(n, at + stride));
      re.set(left);
      re.fill(0, left.length);
      im.fill(0);
      dsp.kernel.dsp_fft(slot.id);
      xr.set(re.subarray(0, bins));
      xi.set(im.subarray(0, bins));

      const right = b.subarray(at, Math.min(n, at + win));
      re.set(right);
      re.fill(0, right.length);
      im.fill(0);
      dsp.kernel.dsp_fft(slot.id);
      for (let k = 0; k < bins; k++) {
        sumRe[k] = sumRe[k]! + (xr[k]! * re[k]! + xi[k]! * im[k]!);
        sumIm[k] = sumIm[k]! + (xr[k]! * im[k]! - xi[k]! * re[k]!);
      }
    }
    re.set(sumRe);
    im.set(sumIm);
    realIfft(dsp, slot, bins);
    return re.slice(0, span + 1);
  } finally {
    slot.close();
  }
}

function betterLag(corr: number, lag: number, best: number, bestLag: number): boolean {
  return corr > best + 1e-12 || (Math.abs(corr - best) <= 1e-12 && Math.abs(lag) < Math.abs(bestLag));
}

export function align(a: Samples, b: Samples, span: number): { corr: number; snr: number; lag: number } {
  const n = Math.min(a.length, b.length);
  span = Math.min(MAX_LAG, Math.max(0, n - 2), Math.max(0, Math.floor(span) || 0));
  if (span === 0) return { ...compareAt(a, b, n, 0), lag: 0 };
  if (span * 2 >= n || n * span < 100_000) {
    let best = { corr: -Infinity, snr: 0, lag: 0 };
    for (let lag = -span; lag <= span; lag++) {
      const candidate = compareAt(a, b, n, lag);
      if (betterLag(candidate.corr, lag, best.corr, best.lag)) best = { ...candidate, lag };
    }
    return best;
  }

  const pa = edges(a, n, span);
  const pb = edges(b, n, span);
  const positive = cross(a, b, n, span);
  const negative = cross(b, a, n, span);
  let approximate = -Infinity;
  let bestLag = 0;
  for (let lag = -span; lag <= span; lag++) {
    const left = Math.min(span, span + lag);
    const right = Math.min(span, span - lag);
    const sa = pa.middle + pa.left[left]! + pa.right[right]!;
    const sb = pb.middle + pb.left[right]! + pb.right[left]!;
    const dot = lag < 0 ? negative[-lag]! : positive[lag]!;
    const corr = correlation(dot, sa, sb);
    if (betterLag(corr, lag, approximate, bestLag)) {
      approximate = corr;
      bestLag = lag;
    }
  }
  return { ...compareAt(a, b, n, bestLag), lag: bestLag };
}

export function magnitudes(x: Samples, win: number, hop: number): Float64Array {
  const core = new Frames(win);
  try {
    const bins = core.bins;
    const frames = Math.floor(x.length / hop) + 1;
    const out = new Float64Array(frames * bins);
    const { re, im } = core.data();
    for (let f = 0; f < frames; f++) {
      core.analyse(x, f * hop - win / 2);
      const base = f * bins;
      for (let b = 0; b < bins; b++) out[base + b] = Math.sqrt(re[b]! ** 2 + im[b]! ** 2);
    }
    return out;
  } finally {
    core.close();
  }
}

export function spectralDistance(ref: Samples, got: Samples, n = Math.min(ref.length, got.length)): { conv: number; lsd: number } {
  const core = new Frames(METRIC_WINDOW);
  try {
    const { bins } = core;
    const { re, im } = core.data();
    const count = Math.floor(n / METRIC_HOP) + 1;
    const first = -METRIC_WINDOW / 2;
    const magnitude = (k: number) => Math.sqrt(re[k]! ** 2 + im[k]! ** 2);
    const floor = (pcm: Samples) => {
      let peak = 0;
      for (let f = 0; f < count; f++) {
        core.analyse(pcm, first + f * METRIC_HOP);
        for (let k = 0; k < bins; k++) peak = Math.max(peak, re[k]! ** 2 + im[k]! ** 2);
      }
      return 0.5 * Math.log(Math.max(peak, 1e-60)) - 80 / 8.686;
    };
    const floorA = floor(ref);
    const floorB = floor(got);
    const magA = new Float64Array(bins);
    let diff = 0;
    let energy = 0;
    let logDiff = 0;
    for (let f = 0; f < count; f++) {
      const start = first + f * METRIC_HOP;
      core.analyse(ref, start);
      for (let k = 0; k < bins; k++) magA[k] = magnitude(k);
      core.analyse(got, start);
      for (let k = 0; k < bins; k++) {
        const a = magA[k]!;
        const b = magnitude(k);
        diff += (a - b) ** 2;
        energy += a ** 2;
        const la = Math.max(Math.log(Math.max(a, 1e-30)), floorA);
        const lb = Math.max(Math.log(Math.max(b, 1e-30)), floorB);
        logDiff += (la - floorA - (lb - floorB)) ** 2;
      }
    }
    return {
      conv: 10 * Math.log10(Math.max(diff, 1e-30) / Math.max(energy, 1e-30)),
      lsd: 8.686 * Math.sqrt(logDiff / (count * bins)),
    };
  } finally {
    core.close();
  }
}

const BARK_EDGES = [
  100, 200, 300, 400, 510, 630, 770, 920, 1080, 1270, 1480, 1720, 2000, 2320, 2700, 3150, 3700,
  4400, 5300, 6400, 7700, 9500, 12000, 15500,
] as const;

function barkBands(sr: number, bins: number): [number, number][] {
  const perBin = sr / 2 / (bins - 1);
  const out: [number, number][] = [];
  let from = 0;
  for (const edge of BARK_EDGES) {
    const to = Math.min(bins, Math.max(from, Math.round(edge / perBin)));
    if (to > from) out.push([from, to]);
    from = to;
    if (from >= bins) break;
  }
  if (from < bins) out.push([from, bins]);
  return out;
}

function bandEnergy(x: Samples, win: number, hop: number, bands: [number, number][]): Float64Array {
  const core = new Frames(win);
  try {
    const { re, im } = core.data();
    const frames = Math.floor(x.length / hop) + 1;
    const out = new Float64Array(frames * bands.length);
    for (let f = 0; f < frames; f++) {
      core.analyse(x, f * hop - win / 2);
      for (let k = 0; k < bands.length; k++) {
        let acc = 0;
        const [start, end] = bands[k]!;
        for (let b = start; b < end; b++) acc += re[b]! ** 2 + im[b]! ** 2;
        out[f * bands.length + k] = acc;
      }
    }
    return out;
  } finally {
    core.close();
  }
}

export function envelopeCorr(
  ref: Samples,
  got: Samples,
  sr: number,
  winMs = 25,
  hopMs = 10,
): number {
  const win = Math.min(4096, Math.max(256, 2 ** Math.round(Math.log2((sr * winMs) / 1000))));
  const hop = Math.max(1, Math.round((sr * hopMs) / 1000));
  const bands = barkBands(sr, win / 2 + 1);
  const a = bandEnergy(ref, win, hop, bands);
  const b = bandEnergy(got, win, hop, bands);
  const n = Math.min(a.length, b.length) - (Math.min(a.length, b.length) % bands.length);
  if (n <= 0) return 0;

  let sum = 0;
  for (let k = 0; k < bands.length; k++) {
    let ma = 0;
    let mb = 0;
    for (let f = 0; f < n; f += bands.length) {
      ma += a[f + k]!;
      mb += b[f + k]!;
    }
    ma /= n / bands.length;
    mb /= n / bands.length;
    let num = 0;
    let da = 0;
    let db = 0;
    for (let f = 0; f < n; f += bands.length) {
      const x = a[f + k]! - ma;
      const y = b[f + k]! - mb;
      num += x * y;
      da += x * x;
      db += y * y;
    }
    sum += correlation(num, da, db);
  }
  return sum / bands.length;
}

export function barkDistance(ref: Samples, got: Samples, sr: number, win = 1024, hop = 256): number {
  const bands = barkBands(sr, win / 2 + 1);
  const a = bandEnergy(ref, win, hop, bands);
  const b = bandEnergy(got, win, hop, bands);
  const frames = Math.min(a.length, b.length) / bands.length;
  if (frames < 1) return 0;

  const size = frames * bands.length;
  const la = new Float64Array(size);
  const lb = new Float64Array(size);
  let peak = 0;
  for (let i = 0; i < size; i++) {
    la[i] = Math.pow(Math.max(a[i]!, 0), 0.15);
    lb[i] = Math.pow(Math.max(b[i]!, 0), 0.15);
    if (la[i]! > peak) peak = la[i]!;
    if (lb[i]! > peak) peak = lb[i]!;
  }
  if (peak === 0) return 0;
  const floor = peak * Math.pow(10, -1.2);

  let acc = 0;
  for (let i = 0; i < size; i++) {
    const d =
      20 * Math.log10(Math.max(la[i]!, floor)) - 20 * Math.log10(Math.max(lb[i]!, floor));
    acc += d * d;
  }
  return Math.sqrt(acc / size);
}

export interface Metrics {
  snr: number;
  corr: number;
  lsd: number;
  conv: number;
}

export function compare(ref: Samples, got: Samples, aligned = true): Metrics {
  const n = Math.min(ref.length, got.length);
  const { corr, snr } = aligned ? align(ref, got, Math.floor(n / 4)) : compareAt(ref, got, n, 0);
  return { corr, snr, ...spectralDistance(ref, got, n) };
}
