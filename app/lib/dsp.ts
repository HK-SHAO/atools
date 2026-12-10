import { FINENESS } from "./params.ts";

type KernelSource = string | ArrayBuffer | Uint8Array;

interface Kernel {
  memory: WebAssembly.Memory;
  dsp_abi(): number;

  dsp_probe_stamp(handle: number): number;
  dsp_probe_check(handle: number, wantD: number, wantB: number): number;
  dsp_probe_want(which: number): number;

  dsp_plan(win: number): number;
  dsp_plan_hann(plan: number): number;

  dsp_slot_open(win: number): number;
  dsp_slot_close(slot: number): void;
  dsp_slot_mem(slot: number): number;
  dsp_slot_words(slot: number): number;
  dsp_fft(slot: number): void;
  dsp_real_ifft(slot: number, bins: number): number;

  dsp_job_open(words: number, bytes: number): number;
  dsp_job_close(handle: number): void;
  dsp_job_d(handle: number): number;
  dsp_job_b(handle: number): number;
  dsp_job_words(handle: number): number;
  dsp_job_bytes(handle: number): number;
  dsp_job_live(): number;

  dsp_rtisi_open(
    frames: number,
    bins: number,
    win: number,
    hop: number,
    samples: number,
    iters: number,
    hasWarm: number,
    flags: number,
    budget: number,
  ): number;
  dsp_rtisi_off(handle: number, which: number): number;
  dsp_rtisi_levels(handle: number, which: number): number;
  dsp_rtisi_seed(handle: number, gamma: number, tolHi: number, tolLo: number): number;
  dsp_rtisi_run(handle: number, from: number, to: number): number;
  dsp_rtisi_finish(handle: number): void;
  dsp_rtisi_close(handle: number): void;

  dsp_stub_rows(): number;
  dsp_stub_sr(index: number): number;
  dsp_stub_win(index: number): number;
  dsp_stub_paint_bytes(w: number): number;
  dsp_stub_luma_bytes(w: number): number;
  dsp_stub_decode_words(n: number): number;
  dsp_stub_fits(w: number): number;
  dsp_stub_paint(handle: number, w: number, sr: number, win: number, exact: number): number;
  dsp_stub_luma(handle: number, w: number, sr: number, win: number, exact: number): number;
  dsp_stub_inset_luma(handle: number, w: number, frames: number, sr: number, win: number): number;
  dsp_stub_decode(handle: number, n: number): number;
}

export const ABI = 11;

const PROBE = 8;

const HOST_D = 7000;
const HOST_B = 40;

export interface Dsp {
  readonly kernel: Kernel;
  f64(ptr: number, len: number): Float64Array;
  u8(ptr: number, len: number): Uint8Array;
}

export interface KernelHost {
  attach(dsp: Dsp | null): void;
  must(): Dsp;
  start(source: KernelSource): Promise<Dsp>;
  ready(): Promise<void>;
}

interface KernelState {
  attached: Dsp | null;
  started: Promise<Dsp> | null;
}

const newKernelState = (): KernelState => ({ attached: null, started: null });

const attach = (state: KernelState, dsp: Dsp | null): void => {
  state.attached = dsp;
};

const must = (state: KernelState): Dsp => {
  if (!state.attached)
    throw new Error(
      "The numeric kernel is not attached: this side must call startKernel first (in production only\n      the worker side attaches it, see app/lib/dsp.ts)",
    );
  return state.attached;
};

const start = (
  state: KernelState,
  source: KernelSource,
): Promise<Dsp> => {
  if (state.started) return state.started;
  const pending = loadDsp(source).then(dsp => {
    attach(state, dsp);
    return dsp;
  });
  state.started = pending;
  void pending.catch(() => {
    if (state.started === pending) state.started = null;
  });
  return pending;
};

const ready = async (state: KernelState): Promise<void> => {
  if (state.started) await state.started;
};

export const createKernelHost = (): KernelHost => {
  const state = newKernelState();
  return {
    attach: dsp => attach(state, dsp),
    must: () => must(state),
    start: source => start(state, source),
    ready: () => ready(state),
  };
};

const kernel = newKernelState();

export const attachKernel = (dsp: Dsp | null): void => {
  attach(kernel, dsp);
};

export const mustKernel = (): Dsp => must(kernel);

export const startKernel = (source: KernelSource): Promise<Dsp> => start(kernel, source);

export const kernelReady = (): Promise<void> => ready(kernel);

const toBuffer = async (source: KernelSource): Promise<ArrayBuffer> => {
  if (typeof source === "string") {
    const response = await fetch(source, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`Could not load the kernel (${response.status})`);
    return response.arrayBuffer();
  }
  if (source instanceof ArrayBuffer) return source;
  const copy = new Uint8Array(source.byteLength);
  copy.set(source);
  return copy.buffer;
};

export async function loadDsp(source: KernelSource): Promise<Dsp> {
  const bytes = await toBuffer(source);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const k = instance.exports as unknown as Kernel;

  if (k.dsp_abi() !== ABI) throw new Error(`Kernel ABI mismatch: build ${k.dsp_abi()}, loader ${ABI}`);

  const h = k.dsp_job_open(PROBE, PROBE);
  if (h === 0) throw new Error("Kernel bootstrap failed: could not open a probe job");
  try {
    const wantD = k.dsp_probe_want(0);
    const wantB = k.dsp_probe_want(1);
    if (k.dsp_probe_stamp(h) !== 1) throw new Error("Kernel bootstrap failed: the probe pattern did not survive the round trip");
    const d = new Float64Array(k.memory.buffer, k.dsp_job_d(h), PROBE);
    const b = new Uint8Array(k.memory.buffer, k.dsp_job_b(h), PROBE);
    for (let i = 0; i < PROBE; i++) {
      if (d[i] !== wantD + i || b[i] !== wantB + i)
        throw new Error(
          `Kernel addressing mismatch: d[${i}] = ${d[i]} / b[${i}] = ${b[i]}, expected ${wantD + i} / ${wantB + i}`,
        );
    }
    for (let i = 0; i < PROBE; i++) {
      d[i] = HOST_D + i;
      b[i] = HOST_B + i;
    }
    if (k.dsp_probe_check(h, HOST_D, HOST_B) !== 1)
      throw new Error("Kernel addressing mismatch: values the host wrote do not read back");
  } finally {
    k.dsp_job_close(h);
  }

  const buffer = (): ArrayBuffer => k.memory.buffer;
  return {
    kernel: k,
    f64: (ptr, len) => new Float64Array(buffer(), ptr, len),
    u8: (ptr, len) => new Uint8Array(buffer(), ptr, len),
  };
}

export interface Plan {
  hann(): Float64Array;
}

export const planOf = (dsp: Dsp, win: number): Plan => {
  const { kernel: k } = dsp;
  const index = k.dsp_plan(win);
  if (index < 0) throw new Error(`The kernel does not accept window length ${win}`);
  return {
    hann: () => dsp.f64(k.dsp_plan_hann(index), win),
  };
};

export interface Slot {
  readonly id: number;
  readonly win: number;
  mem(): Float64Array;
  close(): void;
}

export const openSlot = (dsp: Dsp, win: number): Slot => {
  const k = dsp.kernel;
  const id = k.dsp_slot_open(win);
  if (id === -1) throw new Error(`The kernel does not accept window length ${win}`);
  if (id < 0) throw new Error("Kernel session slots exhausted: a slot taken must be returned (see moon/session.mbt)");
  let open = true;
  const active = (): number => {
    if (!open) throw new Error("The FFT slot was released");
    return id;
  };
  return {
    get id() { return active(); },
    win,
    mem: () => dsp.f64(k.dsp_slot_mem(active()), k.dsp_slot_words(id)),
    close: () => {
      if (open) {
        open = false;
        k.dsp_slot_close(id);
      }
    },
  };
};

export const fftBuffers = (slot: Slot): { re: Float64Array; im: Float64Array } => {
  const m = slot.mem();
  return { re: m.subarray(0, slot.win), im: m.subarray(slot.win, 2 * slot.win) };
};

export const realIfft = (dsp: Dsp, slot: Slot, bins: number): void => {
  if (dsp.kernel.dsp_real_ifft(slot.id, bins) !== 1)
    throw new Error(`The kernel rejected the real inverse transform: slot ${slot.id}, ${bins} rows`);
};

export interface Job {
  readonly handle: number;
  d(): Float64Array;
  b(): Uint8Array;
  close(): void;
}

export const jobSlice = (dsp: Dsp, handle: number, off: number, len: number): Float64Array => {
  const ptr = dsp.kernel.dsp_job_d(handle);
  if (ptr <= 0 || off < 0 || len < 0 || off + len > dsp.kernel.dsp_job_words(handle))
    throw new RangeError("Invalid double arena range");
  return dsp.f64(ptr + off * 8, len);
};

export const jobBytes = (dsp: Dsp, handle: number, off: number, len: number): Uint8Array => {
  const ptr = dsp.kernel.dsp_job_b(handle);
  if (ptr <= 0 || off < 0 || len < 0 || off + len > dsp.kernel.dsp_job_bytes(handle))
    throw new RangeError("Invalid byte arena range");
  return dsp.u8(ptr + off, len);
};

export const openJob = (dsp: Dsp, words: number, bytes: number): Job => {
  const k = dsp.kernel;
  const handle = k.dsp_job_open(words, bytes);
  if (handle === 0) throw new Error(`Could not open a work area: ${words} words + ${bytes} bytes`);
  let open = true;
  return {
    handle,
    d: () => {
      if (!open) throw new Error("The work area was released");
      return dsp.f64(k.dsp_job_d(handle), k.dsp_job_words(handle));
    },
    b: () => {
      if (!open) throw new Error("The work area was released");
      return dsp.u8(k.dsp_job_b(handle), k.dsp_job_bytes(handle));
    },
    close: () => {
      if (open) {
        open = false;
        k.dsp_job_close(handle);
      }
    },
  };
};

export const warmKernel = (dsp: Dsp): Dsp => {
  for (const { win } of FINENESS) planOf(dsp, win);
  attachKernel(dsp);
  return dsp;
};
