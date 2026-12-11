import { useCallback, useLayoutEffect, useRef, useState } from "react";
import DEMO_URL from "../assets/demo.ogg";
import { decodeAudioFile, isMediaContainer, MAX_AUDIO_BYTES, sniffFileAudio, type Decoded } from "../lib/audio";
import type { Samples } from "../lib/arrays";
import { downloadName, sniff } from "../lib/container";
import { t, type Key } from "../lib/i18n";
import { VOICE, clampEncode, sourceSr, type Encode } from "../lib/params";
import { MAX_IMAGE_BYTES } from "../lib/png";
import { resampledLength, sampleRange } from "../lib/resample";
import { Aborted, fitEncode, type Spectrum } from "../lib/spectrum";
import { createScope } from "./pipeline";

interface AudioSource extends Decoded {
  name: string;
}

interface Output {
  spec: Spectrum;
  audio: Samples | null;
  audioFine: boolean;
}

export type Project = Output & (
  | { kind: "audio"; source: AudioSource; ref: Samples; image: Blob; imageName: string; enc: Encode }
  | { kind: "image"; source: { name: string } }
);

type StageKind = "open" | "convert" | "restore" | "refine";
export type Stage = { kind: StageKind; value: number | null } | null;
export type SetEncode = (next: Encode | ((current: Encode) => Encode)) => void;

interface Operation {
  kind: StageKind;
  controller: AbortController;
  restore?: Promise<Samples | null>;
}

interface View {
  project: Project | null;
  stage: Stage;
  error: string | null;
  hint: string | null;
}

interface Result {
  project: Project;
  hint?: string | null;
}

const INITIAL: View = { project: null, stage: null, error: null, hint: null };
const IMAGE_EXT = /\.(png|jpe?g|jpe|webp|gif|bmp|avif)$/i;

export function useStudio() {
  const [io] = useState(createScope);
  const [view, setView] = useState(INITIAL);
  const latest = useRef(INITIAL);
  const active = useRef<Operation | null>(null);
  const decoding = useRef<Promise<Decoded> | null>(null);

  const update = useCallback((patch: Partial<View>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setView(next);
  }, []);

  const stop = useCallback((releaseIdle = false) => {
    const op = active.current;
    active.current = null;
    op?.controller.abort();
    if (op || releaseIdle) io.cancel(releaseIdle);
  }, [io]);

  const cancel = useCallback(() => {
    if (!active.current) return;
    stop(true);
    update({ stage: null });
  }, [stop, update]);

  useLayoutEffect(() => {
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      stop(true);
    };
  }, [cancel, stop]);

  const begin = useCallback((kind: StageKind): Operation => {
    stop();
    const op = { kind, controller: new AbortController() };
    active.current = op;
    update({ stage: { kind, value: null }, error: null });
    return op;
  }, [stop, update]);

  const report = useCallback((op: Operation, value: number) => {
    if (active.current !== op) return;
    const progress = Math.round(value * 100) / 100;
    if (latest.current.stage?.value !== progress)
      update({ stage: { kind: op.kind, value: progress } });
  }, [update]);

  const complete = useCallback(async (op: Operation, fallback: Key, perform: () => Promise<Result>) => {
    try {
      const result = await perform();
      if (active.current !== op) return null;
      active.current = null;
      update({ ...result, stage: null });
      return result.project;
    } catch (cause) {
      if (active.current === op) {
        active.current = null;
        update({
          stage: null,
          error: cause instanceof Aborted ? null : cause instanceof Error ? cause.message : t(fallback),
        });
      }
      return null;
    }
  }, [update]);

  const restore = useCallback((spec: Spectrum, fine = false): Promise<Samples | null> => {
    const project = latest.current.project;
    if (project?.spec !== spec) return Promise.resolve(null);
    const running = active.current;
    if (running && !running.restore) return Promise.resolve(null);
    if (project.audio && (!fine || project.audioFine)) return Promise.resolve(project.audio);
    if (running?.restore) return running.restore;

    const op = begin(fine ? "refine" : "restore");
    op.restore = complete(op, "errRestore", async () => {
      const audio = await io.synthesise(spec, fine, value => report(op, value));
      return { project: { ...project, audio, audioFine: fine } };
    }).then(result => result?.audio ?? null);
    return op.restore;
  }, [begin, complete, io, report]);

  const convert = useCallback(async (op: Operation, source: AudioSource, requested: Encode): Promise<Result> => {
    op.controller.signal.throwIfAborted();
    const [start, end] = sampleRange(source.pcm.length, source.sr, requested.start, requested.end);
    if (end <= start) throw new Error(t("errRange"));
    const nativeRate = sourceSr(source.sr);
    const { enc, note } = fitEncode(
      clampEncode(requested, nativeRate), nativeRate, resampledLength(end - start, source.sr, nativeRate),
    );
    const { spec, ref, image } = await io.convert(source.pcm, source.sr, enc.sr || nativeRate, enc, (value, phase) => {
      if (phase !== "pack") report(op, value * 0.9);
    });
    return {
      project: {
        kind: "audio", source, spec, ref, image, imageName: downloadName(source.name, spec.meta),
        audio: null, audioFine: false, enc,
      },
      hint: note,
    };
  }, [io, report]);

  const apply: SetEncode = useCallback(change => {
    const project = latest.current.project;
    if (project?.kind !== "audio" || active.current) return;
    const next = typeof change === "function" ? change(project.enc) : change;
    const op = begin("convert");
    void complete(op, "errConvert", () => convert(op, project.source, next));
  }, [begin, complete, convert]);

  const waitForDecode = useCallback(async (signal: AbortSignal) => {
    while (decoding.current) await decoding.current.catch(() => {});
    signal.throwIfAborted();
  }, []);

  const loadAudio = useCallback(async (op: Operation, blob: Blob, name: string, media = false) => {
    const signal = op.controller.signal;
    if (media) {
      const decoded = await io.readMedia(blob);
      if (decoded) return convert(op, { ...decoded, name }, VOICE);
      if (blob.size > MAX_AUDIO_BYTES) throw new Error(t("errMediaCodec"));
    }
    if (blob.size > MAX_AUDIO_BYTES) throw new Error(t("errAudioSize"));
    await waitForDecode(signal);
    const pending = (async () => {
      const bytes = await blob.arrayBuffer();
      signal.throwIfAborted();
      return decodeAudioFile(bytes, io.decodeAudio, signal);
    })();
    decoding.current = pending;
    let decoded: Decoded;
    try {
      decoded = await pending;
    } finally {
      decoding.current = null;
    }
    return convert(op, { ...decoded, name }, VOICE);
  }, [convert, io, waitForDecode]);

  const open = useCallback((file: File) => {
    const op = begin("open");
    return complete(op, "errFile", async () => {
      if (file.size === 0) throw new Error(t("errEmptyFile"));
      const signal = op.controller.signal;
      const head = new Uint8Array(await file.slice(0, 36).arrayBuffer());
      signal.throwIfAborted();
      const audioType = await sniffFileAudio(file, head);
      signal.throwIfAborted();
      const image = sniff(head) !== "?" || !audioType &&
        (file.type.startsWith("image/") || IMAGE_EXT.test(file.name));
      if (!image) return loadAudio(op, file, file.name, isMediaContainer(audioType, file.name));

      if (file.size > MAX_IMAGE_BYTES) throw new Error(t("errImage"));
      const { spec, mode, guessed } = await io.readImage(file, file.name);
      const hint = guessed ? t("hintGuessed")
        : spec.meta.exact && spec.phaseWeak ? t("hintWeakPhase")
        : spec.meta.exact && !spec.phaseCos && !spec.precision ? t("hintNoPhase")
        : mode === "degraded" ? t("readDegraded")
        : null;
      return {
        project: { kind: "image", source: { name: file.name }, spec, audio: null, audioFine: false },
        hint,
      };
    });
  }, [begin, complete, io, loadAudio]);

  const demo = useCallback(() => {
    const op = begin("open");
    return complete(op, "errDemo", async () => {
      const signal = op.controller.signal;
      const res = await fetch(DEMO_URL, { signal });
      if (!res.ok) throw new Error(t("errDemo"));
      const blob = await res.blob();
      signal.throwIfAborted();
      return loadAudio(op, blob, "demo");
    });
  }, [begin, complete, loadAudio]);

  const clear = useCallback(() => {
    stop(true);
    update(INITIAL);
  }, [stop, update]);

  return { ...view, open, demo, clear, cancel, setEnc: apply, restore };
}
