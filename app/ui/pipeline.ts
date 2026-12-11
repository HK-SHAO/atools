import type { Samples } from "../lib/arrays";
import type { Decoded as Audio } from "../lib/audio";
import type { LossRow } from "../lib/audit";
import type { Decoded } from "../lib/image";
import { t } from "../lib/i18n";
import type { Encode } from "../lib/params";
import { slice } from "../lib/resample";
import { Aborted, type Spectrum } from "../lib/spectrum";

export interface Converted {
  spec: Spectrum;
  ref: Samples;
  image: Blob;
}

type WorkerConversion = Omit<Converted, "ref"> & { ref: Samples | null };

interface DemoConversion extends Converted {
  source: Audio;
  enc: Encode;
  note: string | null;
}

export type Job =
  | { kind: "demo" }
  | { kind: "decodeAudio"; bytes: Uint8Array<ArrayBuffer>; head: string }
  | { kind: "readMedia"; file: Blob }
  | { kind: "convert"; pcm: Samples; from: number; to: number; enc: Encode; reuseSource: boolean }
  | { kind: "synthesise"; spec: Spectrum; fine: boolean }
  | { kind: "readImage"; file: Blob; name: string }
  | { kind: "audit"; ref: Samples; spec: Spectrum; png: Blob; name: string; cached?: Samples | null };

type Phase = "encode" | "pack";
type Progress = (value: number, phase?: Phase) => void;

export type FromWorker =
  | { kind: "progress"; value: number; phase?: Phase }
  | { kind: "done"; value: DemoConversion | WorkerConversion | Decoded | Samples | Audio | LossRow[] | null }
  | { kind: "error"; message: string };

export interface Scope {
  demo(onProgress?: Progress): Promise<DemoConversion>;
  decodeAudio(bytes: Uint8Array<ArrayBuffer>, head: string): Promise<Audio>;
  readMedia(file: Blob): Promise<Audio | null>;
  convert(
    pcm: Samples,
    from: number,
    to: number,
    enc: Encode,
    onProgress?: Progress,
  ): Promise<Converted>;
  synthesise(spec: Spectrum, fine: boolean, onProgress?: (value: number) => void): Promise<Samples>;
  readImage(file: Blob, name: string): Promise<Decoded>;
  audit(
    ref: Samples,
    spec: Spectrum,
    png: Blob,
    name: string,
    onProgress?: (value: number) => void,
    cachedAudio?: Samples | null,
  ): Promise<LossRow[]>;
  cancel(releaseIdle?: boolean): void;
}

interface Pending {
  resolve: (value: never) => void;
  reject: (reason: unknown) => void;
  progress?: Progress;
  owner: symbol;
}

let worker: Worker | null = null;
let active: Pending | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
const queue: { request: Job; pending: Pending; transfer: Transferable[] }[] = [];

function closeWorker(): void {
  clearTimeout(idle);
  idle = undefined;
  const live = worker;
  worker = null;
  if (!live) return;
  live.onmessage = null;
  live.onerror = null;
  live.onmessageerror = null;
  live.terminate();
}

function closePipeline(reason: unknown): void {
  closeWorker();
  active?.reject(reason);
  active = null;
  for (const { pending } of queue.splice(0)) pending.reject(reason);
}

function connect(): Worker {
  const live = new Worker(new URL("./pipeline.worker.ts", import.meta.url), { type: "module" });
  live.onmessage = (event: MessageEvent<FromWorker>) => {
    if (live !== worker || !active) return;
    const message = event.data;
    if (message.kind === "progress") {
      active.progress?.(message.value, message.phase);
      return;
    }
    if (message.kind === "error") active.reject(new Error(message.message));
    else active.resolve(message.value as never);
    active = null;
    advance();
  };
  live.onerror = () => {
    if (live === worker) closePipeline(new Error(t("errKernel")));
  };
  live.onmessageerror = () => {
    if (live === worker) closePipeline(new Error(t("errKernelMessage")));
  };
  worker = live;
  return live;
}

function advance(): void {
  if (active) return;
  clearTimeout(idle);
  idle = undefined;
  while (queue.length) {
    const next = queue.shift()!;
    try {
      (worker ?? connect()).postMessage(next.request, next.transfer);
      active = next.pending;
      return;
    } catch (error) {
      next.pending.reject(error);
    }
  }
  if (worker) idle = setTimeout(closeWorker, 30_000);
}

export function createScope(): Scope {
  const owner = Symbol();
  const send = <T>(request: Job, progress?: Progress, transfer: Transferable[] = []): Promise<T> =>
    new Promise((resolve, reject) => {
      queue.push({
        request,
        pending: { resolve, reject, progress, owner },
        transfer,
      });
      advance();
    });

  return {
    demo: onProgress => send<DemoConversion>({ kind: "demo" }, onProgress),
    decodeAudio: (bytes, head) => send<Audio>({ kind: "decodeAudio", bytes, head }, undefined, [bytes.buffer]),
    readMedia: file => send<Audio | null>({ kind: "readMedia", file }),
    convert: async (source, from, to, enc, onProgress) => {
      const pcm = slice(source, from, enc.start, enc.end);
      const reuseSource = pcm === source;
      const result = await send<WorkerConversion>({ kind: "convert", pcm, from, to, enc, reuseSource },
        onProgress, reuseSource ? [] : [pcm.buffer]);
      return { ...result, ref: result.ref ?? source };
    },
    synthesise: (spec, fine, onProgress) =>
      send<Samples>({ kind: "synthesise", spec, fine }, onProgress),
    readImage: (file, fileName) => send<Decoded>({ kind: "readImage", file, name: fileName }),
    audit: (ref, spec, png, fileName, onProgress, cachedAudio) =>
      send<LossRow[]>({ kind: "audit", ref, spec, png, name: fileName, cached: cachedAudio }, onProgress),
    cancel: (releaseIdle = false) => {
      for (let i = queue.length - 1; i >= 0; i--) {
        const { pending } = queue[i]!;
        if (pending.owner !== owner) continue;
        queue.splice(i, 1);
        pending.reject(new Aborted());
      }
      if (active?.owner === owner) {
        active.reject(new Aborted());
        active = null;
        closeWorker();
        advance();
      }
      if (releaseIdle && !active && queue.length === 0) closeWorker();
    },
  };
}

const dispose = () => closePipeline(new Aborted());
globalThis.addEventListener?.("pagehide", dispose);
import.meta.hot?.dispose(() => {
  globalThis.removeEventListener?.("pagehide", dispose);
  dispose();
});
