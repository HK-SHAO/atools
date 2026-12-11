import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Samples } from "../lib/arrays";
import type { LossRow } from "../lib/audit";
import { t, type Key } from "../lib/i18n";
import { hasStrongPhase, type Meta, type Spectrum } from "../lib/spectrum";
import { wavFile } from "../lib/wav";
import { Fold } from "./Fold";
import { ParamPanel } from "./ParamPanel";
import { buildSheet } from "./raster";
import { Spectrogram } from "./Spectrogram";
import { useAudit } from "./useAudit";
import { clock, usePlayback } from "./usePlayback";
import type { Project, SetEncode, Stage } from "./useStudio";

const CASE_LABEL: Record<LossRow["kind"], Key> = {
  original: "case",
  lossy: "caseLossy",
  half: "caseHalf",
};

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${Math.round(bytes / 1024)} KiB`;
  return `${(bytes / 1048576).toFixed(1)} MiB`;
}

const downloads = new WeakMap<Blob, { url: string; release: ReturnType<typeof setTimeout> }>();

function download(blob: Blob, filename: string): void {
  const previous = downloads.get(blob);
  if (previous) clearTimeout(previous.release);
  const url = previous?.url ?? URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    downloads.set(blob, {
      url,
      release: setTimeout(() => {
        URL.revokeObjectURL(url);
        downloads.delete(blob);
      }, 30_000),
    });
  }
}

function QualityResults({ rows, compact }: { rows: LossRow[]; compact: boolean }) {
  return (
    <table className="metrics">
      <caption className="sr-only">{t("quality")}</caption>
      <thead>
        <tr>
          <th scope="col">{t("imageVariant")}</th>
          {!compact && <th scope="col">{t("correlation")}</th>}
          {!compact && <th scope="col">{t("snr")}</th>}
          <th scope="col">{t("lossLsd")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.kind}>
            <th scope="row">{t(CASE_LABEL[row.kind])}</th>
            {!compact && <td>{Math.round((row.corr ?? 0) * 100)}%</td>}
            {!compact && <td>{row.snr?.toFixed(1)}{"\u00a0dB"}</td>}
            <td>{row.lsd.toFixed(1)}{"\u00a0dB"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface Props {
  project: Project;
  onEnc: SetEncode;
  restore: (spec: Spectrum, fine?: boolean) => Promise<Samples | null>;
  stage: Stage;
  hint: string | null;
  onClear: () => void;
}

export function Workbench({ project, onEnc, restore, stage, hint, onClear }: Props) {
  const { spec, audio, audioFine } = project;
  const { meta } = spec;
  const name = project.source.name;
  const duration = meta.samples / meta.sr;
  const busy = stage !== null;
  const blocked = busy && stage.kind !== "restore";
  const sheet = useMemo(() => buildSheet(spec, 360), [spec]);
  const audioSource = project.kind === "audio" ? project : null;
  const generated = audioSource?.source.generated === true;
  const preview = generated ? audioSource.ref : audio;
  const prepare = useCallback(() => restore(spec), [restore, spec]);
  const playback = usePlayback(spec, preview, prepare, blocked);
  const totalTime = clock(duration);
  const audit = useAudit(audioSource?.ref ?? null, spec, audioSource?.image ?? null, name, busy, audioFine ? null : audio);
  const wav = useRef<{ pcm: Samples; blob: Blob } | null>(null);
  const pendingSave = useRef<AbortController | null>(null);
  const [save, setSave] = useState<{ meta: Meta; kind: "packing" | "error" } | null>(null);
  const packing = save?.meta === meta && save.kind === "packing";

  const stopSave = useCallback(() => {
    pendingSave.current?.abort();
    pendingSave.current = null;
  }, []);
  useLayoutEffect(() => {
    const hide = () => {
      stopSave();
      wav.current = null;
      setSave(null);
    };
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      stopSave();
      wav.current = null;
    };
  }, [spec, stopSave]);
  useLayoutEffect(() => {
    if (wav.current?.pcm !== preview) wav.current = null;
  }, [preview]);
  useLayoutEffect(() => {
    if (!blocked || !pendingSave.current) return;
    stopSave();
    setSave(null);
  }, [blocked, stopSave]);

  async function saveAudio() {
    if (busy || pendingSave.current) return;
    const task = new AbortController();
    pendingSave.current = task;
    setSave(null);
    try {
      const pcm = preview ?? await prepare();
      if (!pcm || task.signal.aborted) return;
      if (wav.current?.pcm !== pcm) {
        setSave({ meta, kind: "packing" });
        const blob = await wavFile(pcm, meta.sr, task.signal);
        if (task.signal.aborted) return;
        wav.current = { pcm, blob };
      }
      download(wav.current.blob, `${name.replace(/\.[^.]+$/, "") || "spectrum"}.wav`);
    } catch {
      if (!task.signal.aborted) setSave({ meta, kind: "error" });
    } finally {
      if (pendingSave.current === task) {
        pendingSave.current = null;
        setSave(current => current?.kind === "packing" ? null : current);
      }
    }
  }

  const compact = !meta.exact;
  const verifyLabel = audit.loss
    ? audit.loss.some(row => row.kind === "original" && row.identical) ? "selfCheck" : "verifyDone"
    : audit.checking ? "cancel" : "verify";
  const refineBlocked = generated || audioFine || busy || audit.checking || hasStrongPhase(spec);
  const refine = (
    <button type="button" className="act refine-action"
      aria-disabled={refineBlocked} aria-live="polite" onClick={() => {
        if (!refineBlocked) void restore(spec, true);
      }}>
      {t(generated ? "sourceAudio" : audioFine ? "hintRefined" : "rebuildPhase")}
    </button>
  );

  return (
    <div className="workspace">
      <section className="card preview" aria-labelledby="current-file">
        <div className="project-head">
          <h2 id="current-file" dir="auto">{name}</h2>
          <div className="project-tools">
            <div className="transport">
              <button
                type="button"
                className="act play"
                onClick={playback.toggle}
                disabled={duration <= 0 || blocked}
                aria-label={t(playback.playing ? "pause" : "play")}
              >
                <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">
                  {playback.playing ? (
                    <path d="M9 6v12M15 6v12" />
                  ) : (
                    <path d="M8 5.5 18.5 12 8 18.5Z" fill="currentColor" stroke="none" />
                  )}
                </svg>
              </button>
              <p className="time" dir="ltr">
                <span className="elapsed" data-total={totalTime}>
                  <span ref={playback.timeRef}>{clock(0, duration)}</span>
                </span>{" "}
                <span className="muted">/ {totalTime}</span>
              </p>
            </div>
            <button type="button" className="act quiet" onClick={onClear}>{t("clear")}</button>
          </div>
        </div>

        <Spectrogram
          sheet={sheet}
          timelineRef={playback.timelineRef}
          headRef={playback.headRef}
          onSeek={playback.seek}
          onScrub={playback.scrub}
          onCancel={playback.cancelScrub}
          disabled={blocked || duration <= 0}
        />

        <div className="output">
          <div className="facts">
            <span>{meta.sr / 1000} kHz</span>
            {audioSource && (
              <>
                <span>{t(compact ? "storeCompact" : "storeExact")}</span>
                <span>{fileSize(audioSource.image.size)}</span>
              </>
            )}
          </div>
          <div className="actions exports">
            {audioSource && (
              <button type="button" className="act primary" disabled={blocked}
                onClick={() => download(audioSource.image, audioSource.imageName)}>
                {t("saveImage")}
              </button>
            )}
            <button type="button" className={audioSource ? "act" : "act primary"}
              aria-disabled={busy || packing} aria-live="polite" onClick={() => void saveAudio()}>
              {t(packing ? "savingWav" : "saveAudio")}
            </button>
            {!audioSource && refine}
          </div>
        </div>

        {hint && <p className="muted" role="status">{hint}</p>}
        {playback.error && <p className="notice error" role="alert">{playback.error}</p>}
        {save?.meta === meta && save.kind === "error" && <p className="notice error" role="alert">{t("errSaveAudio")}</p>}

        {audioSource && (
          <Fold label={t("quality")} className="quality" onClose={audit.cancel}>
            <div className="actions quality-tools">
              <button type="button" className="act"
                aria-disabled={busy || !!audit.loss} aria-live="polite" onClick={() => {
                  if (busy || audit.loss) return;
                  if (audit.checking) audit.cancel();
                  else void audit.check();
                }}>
                {t(verifyLabel)}
              </button>
              {refine}
            </div>
            {audit.checking && <progress aria-label={t("verifying")} max={1} value={audit.progress} />}
            {audit.error && <p className="notice error" role="alert">{audit.error}</p>}
            {audit.loss && <QualityResults rows={audit.loss} compact={compact} />}
          </Fold>
        )}
      </section>

      {audioSource && (
        <ParamPanel
          enc={audioSource.enc}
          srcSr={audioSource.source.sr}
          srcDuration={audioSource.source.pcm.length / audioSource.source.sr}
          busy={busy}
          onEnc={onEnc}
        />
      )}
    </div>
  );
}
