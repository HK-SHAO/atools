import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { VOICE } from "../lib/params";
import { Aborted, type Spectrum } from "../lib/spectrum";
import { createScope, type FromWorker, type Job } from "./pipeline";

class TestWorker {
  static instances: TestWorker[] = [];
  readonly requests: Job[] = [];
  readonly transferCounts: number[] = [];
  terminated = false;
  onmessage: ((event: { data: FromWorker }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;

  constructor() {
    TestWorker.instances.push(this);
  }

  postMessage(request: Job, transfer: Transferable[]) {
    this.transferCounts.push(transfer.length);
    this.requests.push(structuredClone(request, { transfer }));
  }

  terminate() {
    this.terminated = true;
  }
}

const pcm = Float32Array.of(0.25, 0.5);
const spec: Spectrum = {
  meta: { sr: 8000, win: 256, hop: 64, frames: 1, bins: 129, samples: 2, bits: 8, ref: 0, exact: false },
  levels: new Uint8Array(129),
  phaseCos: null,
  phaseSin: null,
};
const done: FromWorker = { kind: "done", value: pcm };
const converted: FromWorker = { kind: "done", value: { spec, ref: pcm, image: new Blob() } };

beforeEach(() => {
  TestWorker.instances = [];
  vi.stubGlobal("Worker", TestWorker);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("cancels one scope, ignores its late messages, and keeps another scope's queued work", async () => {
  const studio = createScope();
  const other = createScope();
  const progress = vi.fn();
  const first = studio.synthesise(spec, false, progress);
  const queued = studio.synthesise(spec, true);
  const keep = other.synthesise(spec, false);
  const original = TestWorker.instances[0]!;
  const lateMessage = original.onmessage!;
  expect(original.requests).toHaveLength(1);

  studio.cancel();
  await expect(first).rejects.toBeInstanceOf(Aborted);
  await expect(queued).rejects.toBeInstanceOf(Aborted);
  expect(original.terminated).toBe(true);
  expect(original.onmessage).toBeNull();
  lateMessage({ data: { kind: "progress", value: 1 } });
  lateMessage({ data: { kind: "error", message: "late" } });
  expect(progress).not.toHaveBeenCalled();

  const replacement = TestWorker.instances[1]!;
  expect(replacement.requests).toHaveLength(1);
  replacement.onmessage?.({ data: done });
  await expect(keep).resolves.toEqual(pcm);
  vi.runOnlyPendingTimers();
  expect(replacement.terminated).toBe(true);
});

test("a worker failure settles the queue and the next job can reconnect", async () => {
  const studio = createScope();
  const first = studio.synthesise(spec, false);
  const queued = studio.synthesise(spec, true);
  const original = TestWorker.instances[0]!;
  original.onerror?.();
  await expect(first).rejects.toBeInstanceOf(Error);
  await expect(queued).rejects.toBeInstanceOf(Error);
  expect(original.terminated).toBe(true);

  const retry = studio.synthesise(spec, false);
  TestWorker.instances[1]!.onmessage?.({ data: done });
  await expect(retry).resolves.toEqual(pcm);
});

test("only transfers owned input buffers and can release an idle worker immediately", async () => {
  const studio = createScope();
  const source = Float32Array.of(1, 2, 3, 4);
  const full = studio.convert(source, 8000, 8000, VOICE);
  const worker = TestWorker.instances[0]!;
  expect(worker.transferCounts).toEqual([0]);
  expect(worker.requests[0]).toMatchObject({ kind: "convert", reuseSource: true });
  worker.onmessage?.({ data: { kind: "done", value: { spec, ref: null, image: new Blob() } } });
  expect((await full).ref).toBe(source);

  const cropped = studio.convert(source, 8000, 8000, { ...VOICE, start: 1 / 8000, end: 3 / 8000 });
  expect(worker.transferCounts).toEqual([0, 1]);
  expect(worker.requests[1]).toMatchObject({ kind: "convert", pcm: Float32Array.of(2, 3), reuseSource: false });
  expect(source).toEqual(Float32Array.of(1, 2, 3, 4));
  worker.onmessage?.({ data: converted });
  expect((await cropped).ref).toBe(pcm);

  const bytes = Uint8Array.of(1, 2, 3);
  const fallback = studio.decodeAudio(bytes, "WAV");
  expect(bytes.byteLength).toBe(0);
  expect(worker.requests[2]).toMatchObject({ kind: "decodeAudio", bytes: Uint8Array.of(1, 2, 3) });
  worker.onmessage?.({ data: { kind: "done", value: { pcm, sr: 8000 } } });
  await fallback;

  expect(worker.terminated).toBe(false);
  studio.cancel(true);
  expect(worker.terminated).toBe(true);
});
