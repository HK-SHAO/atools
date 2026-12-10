import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { Samples } from "../lib/arrays";
import type { LossRow } from "../lib/audit";
import type { ReadMode } from "../lib/container";
import { t, type Key } from "../lib/i18n";
import { hasStrongPhase, type Spectrum } from "../lib/spectrum";
import { wavFile } from "../lib/wav";
import { Fold } from "./Fold";
import { ParamPanel } from "./ParamPanel";
import { buildSheet } from "./raster";
import { Spectrogram } from "./Spectrogram";
import { useAudit } from "./useAudit";
import { clock, usePlayback } from "./usePlayback";
import type { Project, SetEncode, Stage } from "./useStudio";

const MODE_NOTE: Record<ReadMode, Key | null> = {
  exact: "readExact",
  compact: null,
  degraded: "readDegraded",
  foreign: "readForeign",
};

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
  const original = rows[0];
  return (
    <>
      {!compact && original && original.identical && (
        <p className="muted">{t("selfCheck")}</p>
      )}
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
              {!compact && <td>{row.snr?.toFixed(1)} dB</td>}
              <td>{row.lsd.toFixed(1)} dB</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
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
  const prepare = useCallback(() => restore(spec), [restore, spec]);
  const playback = usePlayback(spec, audio, prepare, blocked);
  const audioSource = project.kind === "audio" ? project : null;
  const audit = useAudit(audioSource?.ref ?? null, spec, audioSource?.image ?? null, name, busy, audioFine ? null : audio);
  const wav = useRef<{ pcm: Samples; blob: Blob } | null>(null);

  useLayoutEffect(() => () => { wav.current = null; }, [audio, spec]);

  function saveAudio() {
    if (busy) return;
    if (!audio) {
      void prepare();
      return;
    }
    if (wav.current?.pcm !== audio) {
      wav.current = { pcm: audio, blob: new Blob([wavFile(audio, meta.sr)], { type: "audio/wav" }) };
    }
    download(wav.current.blob, `${name.replace(/\.[^.]+$/, "") || "spectrum"}.wav`);
  }

  const compact = !meta.exact;
  const imageNote = project.kind === "image" ? MODE_NOTE[project.mode] : null;
  const canRefine = !hasStrongPhase(spec);
  const qualityAvailable = audioSource || canRefine;

  return (
    <div className="workspace">
      <section className="card preview" aria-labelledby="current-file">
        <div className="project-head">
          <h2 id="current-file" dir="auto">{name}</h2>
          <button type="button" className="act quiet" onClick={onClear}>{t("clear")}</button>
        </div>

        <div className="transport">
          <button
            type="button"
            className="act play"
            onClick={playback.toggle}
            disabled={duration <= 0 || blocked}
          >
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">
              {playback.playing ? (
                <path d="M9 6v12M15 6v12" />
              ) : (
                <path d="M8 5.5 18.5 12 8 18.5Z" fill="currentColor" stroke="none" />
              )}
            </svg>
            {playback.playing ? t("pause") : t("play")}
          </button>
          <p className="time">
            <span ref={playback.timeRef}>0:00</span>
            <span className="muted"> / {clock(duration)}</span>
          </p>
          <p className="output-label">{t("outputAudio")}</p>
        </div>

        <Spectrogram
          sheet={sheet}
          timelineRef={playback.timelineRef}
          headRef={playback.headRef}
          onSeek={playback.seek}
          onScrub={playback.scrub}
          onCancel={playback.cancelScrub}
          disabled={blocked}
        />

        <div className="facts">
          <span>{meta.sr / 1000} kHz</span>
          {audioSource && (
            <>
              <span>{t(compact ? "storeCompact" : "storeExact")}</span>
              <span>{fileSize(audioSource.image.size)}</span>
            </>
          )}
        </div>

        {(hint || imageNote) && <p className="muted">{hint ?? (imageNote && t(imageNote))}</p>}
        {playback.error && <p className="notice error" role="alert">{playback.error}</p>}

        <div className="actions exports">
          {audioSource && (
            <button type="button" className="act primary" disabled={blocked}
              onClick={() => download(audioSource.image, audioSource.imageName)}>
              {t("saveImage")}
            </button>
          )}
          <button type="button" className={audioSource ? "act" : "act primary"}
            aria-disabled={busy} onClick={saveAudio}>
            {t(audio ? "saveAudio" : "prepareAudio")}
          </button>
        </div>

        {qualityAvailable && (
          <Fold label={t("quality")} className="quality" onClose={audit.cancel}>
            <div className="actions">
              {audioSource && (
                <button type="button" className="act" disabled={busy}
                  onClick={audit.checking ? audit.cancel : audit.check}>
                  {t(audit.checking ? "cancel" : "verify")}
                </button>
              )}
              {canRefine && (
                <button type="button" className="act" aria-disabled={busy || audit.checking || audioFine}
                  onClick={() => {
                    if (!busy && !audit.checking && !audioFine) void restore(spec, true);
                  }}>
                  {t(audioFine ? "hintRefined" : "rebuildPhase")}
                </button>
              )}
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
