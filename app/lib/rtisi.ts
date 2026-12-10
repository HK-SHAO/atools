import { jobBytes, jobSlice, mustKernel } from "./dsp.ts";
import { seedWithAnchor, TUNE, type PhaseAnchor } from "./phase.ts";

export interface Band {
  levels: Uint8Array;
  lo: Float64Array;
  hi: Float64Array;
}

interface RtisiOptions {
  iters?: number;
  warm?: Float64Array | null;
  seed?: { anchor?: PhaseAnchor | null; cues?: Uint8Array };
  budget?: number;
  band?: Band | null;
  tick?: (m: number, frames: number) => Promise<void> | void;
}

const PART = { mag: 0, warm: 1, y: 2, band: 4 } as const;
const LEVELS = { band: 0, magnitude: 1, cues: 2 } as const;
const FLAGS = { band: 1, indexed: 2, separateBand: 4, cues: 8 } as const;
const LUT_SIZE = 256;
const CUE_BYTES_PER_FRAME = 6;

export async function rtisiLa(
  mag: Float64Array | { levels: Uint8Array; lut: Float64Array },
  frames: number,
  bins: number,
  win: number,
  hop: number,
  samples: number,
  opts: RtisiOptions = {},
): Promise<Float64Array> {
  const dsp = mustKernel();
  const k = dsp.kernel;
  const fb = frames * bins;
  const indexed = !(mag instanceof Float64Array);
  if (indexed ? mag.levels.length < fb || mag.lut.length < LUT_SIZE : mag.length < fb)
    throw new Error("Incomplete RTISI magnitudes");
  if (opts.warm && opts.seed) throw new Error("Choose either explicit phases or a generated phase seed");
  const band = opts.band ?? null;
  if (band && (band.levels.length < fb || band.lo.length < LUT_SIZE || band.hi.length < LUT_SIZE))
    throw new Error("Incomplete RTISI band");
  if (opts.warm && opts.warm.length < fb) throw new Error(`Phase seed too short: ${opts.warm.length} < ${fb}`);
  const cues = opts.seed?.cues;
  if (cues && cues.length !== frames * CUE_BYTES_PER_FRAME)
    throw new Error("Invalid RTISI phase cue length");
  const separateBand = indexed && band !== null && band.levels !== mag.levels;
  const flags = (band ? FLAGS.band : 0) | (indexed ? FLAGS.indexed : 0) |
    (separateBand ? FLAGS.separateBand : 0) | (cues ? FLAGS.cues : 0);

  const h = k.dsp_rtisi_open(
    frames,
    bins,
    win,
    Math.max(1, Math.round(hop)),
    samples,
    Math.max(1, opts.iters ?? TUNE.rtisiIters),
    opts.warm || opts.seed ? 1 : 0,
    flags,
    opts.budget ?? TUNE.rtisiBudget,
  );
  if (h === 0) throw new Error(`Could not open an RTISI job: frames=${frames} win=${win} bins=${bins}`);

  try {
    const view = (which: number, len: number): Float64Array =>
      jobSlice(dsp, h, k.dsp_rtisi_off(h, which), len);
    if (indexed) {
      view(PART.mag, LUT_SIZE).set(mag.lut.subarray(0, LUT_SIZE));
      jobBytes(dsp, h, k.dsp_rtisi_levels(h, LEVELS.magnitude), fb).set(mag.levels.subarray(0, fb));
    } else {
      view(PART.mag, fb).set(mag.subarray(0, fb));
    }
    if (cues) jobBytes(dsp, h, k.dsp_rtisi_levels(h, LEVELS.cues), cues.length).set(cues);
    if (opts.warm) view(PART.warm, fb).set(opts.warm.subarray(0, fb));
    if (opts.seed) {
      if (k.dsp_rtisi_seed(h, TUNE.gamma, TUNE.tol[0], TUNE.tol[1]) !== 1)
        throw new Error("Could not seed the RTISI job");
      if (opts.seed.anchor) seedWithAnchor(view(PART.warm, fb), opts.seed.anchor);
    }
    if (band) {
      if (!indexed || separateBand)
        jobBytes(dsp, h, k.dsp_rtisi_levels(h, LEVELS.band), fb).set(band.levels.subarray(0, fb));
      const table = view(PART.band, 2 * LUT_SIZE);
      table.set(band.lo.subarray(0, LUT_SIZE));
      table.set(band.hi.subarray(0, LUT_SIZE), LUT_SIZE);
    }

    const tick = opts.tick;
    const chunk = Math.max(1, Math.min(64, frames >>> 6));
    for (let from = 0; from < frames; from += chunk) {
      const to = Math.min(frames, from + chunk);
      k.dsp_rtisi_run(h, from, to);
      const pause = tick?.(to, frames);
      if (pause) await pause;
    }
    k.dsp_rtisi_finish(h);
    return view(PART.y, samples).slice();
  } finally {
    k.dsp_rtisi_close(h);
  }
}
