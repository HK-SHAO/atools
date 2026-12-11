import kernelUrl from "../../moon/_build/wasm/release/build/dsp.wasm?url";
import { audit } from "../lib/audit";
import { decodeAudioFallback } from "../lib/audio-codecs";
import { startKernel } from "../lib/dsp";
import { t } from "../lib/i18n";
import { imageToSpectrum, spectrumToPng } from "../lib/image";
import { resample } from "../lib/resample";
import { cutoffOf, encode, synthesise, type Spectrum } from "../lib/spectrum";
import type { FromWorker, Job } from "./pipeline";

interface WorkerGlobal {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<Job>) => void) | null;
}

const worker = self as unknown as WorkerGlobal;

const specBuffers = (spec: Spectrum): ArrayBuffer[] =>
  [spec.levels, spec.phaseCos, spec.phaseSin, spec.phaseW, spec.phaseCues,
    spec.precision?.low, spec.precision?.angle, spec.precision?.valid]
    .map(view => view?.buffer)
    .filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer);

async function run(request: Job): Promise<void> {
  const report = (value: number): void => worker.postMessage({ kind: "progress", value });

  try {
    if (request.kind === "decodeAudio") {
      const decoded = await decodeAudioFallback(request.bytes, request.head);
      worker.postMessage({ kind: "done", value: decoded }, [decoded.pcm.buffer]);
      return;
    }
    if (request.kind === "readMedia") {
      const { readMedia } = await import("../lib/media");
      const audio = await readMedia(request.file);
      worker.postMessage({ kind: "done", value: audio }, audio ? [audio.pcm.buffer] : []);
      return;
    }
    await startKernel(kernelUrl);
    if (request.kind === "convert") {
      const { pcm, from, to, enc } = request;
      const cutoff = cutoffOf(enc);
      const ref = from === to && cutoff <= 0 ? pcm : resample(pcm, from, to, cutoff);
      const spec = await encode(ref, to, enc, undefined, value => {
        worker.postMessage({ kind: "progress", phase: "encode", value });
      });
      worker.postMessage({ kind: "progress", phase: "pack", value: 0 });
      const image = await spectrumToPng(spec);
      const outputRef = ref === pcm && request.reuseSource ? null : ref;
      const transfer = specBuffers(spec);
      if (outputRef) transfer.push(outputRef.buffer);
      worker.postMessage({ kind: "done", value: { spec, ref: outputRef, image } }, transfer);
      return;
    }
    if (request.kind === "synthesise") {
      const pcm = await synthesise(request.spec, undefined, report, request.fine ? "fine" : "fast");
      worker.postMessage({ kind: "done", value: pcm }, [pcm.buffer]);
      return;
    }
    if (request.kind === "readImage") {
      const decoded = await imageToSpectrum(request.file, request.name);
      worker.postMessage({ kind: "done", value: decoded }, specBuffers(decoded.spec));
      return;
    }
    const rows = await audit(request.ref, request.spec, request.png, request.name, undefined, report, request.cached);
    worker.postMessage({ kind: "done", value: rows });
  } catch (error) {
    worker.postMessage({
      kind: "error",
      message: error instanceof Error ? error.message : t("errPipeline"),
    });
  }
}

worker.onmessage = event => {
  void run(event.data);
};
