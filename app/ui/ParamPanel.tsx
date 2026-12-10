import { useCallback, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { BITS_OPTIONS, FINENESS, clampEncode, sourceSr, winOf, type Encode } from "../lib/params";
import { Fold } from "./Fold";
import type { SetEncode } from "./useStudio";

const SAMPLE_RATES = [8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 88200];
const BAND_LIMITS = [1000, 2000, 3000, 4000, 6000, 8000, 12000, 16000, 20000];

const frequency = (hz: number) => hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`;

function options(value: number, values: number[], min: number, limit: number) {
  return [...new Set([...values, value])].filter(v => v >= min && v < limit).sort((a, b) => a - b);
}

interface Props {
  enc: Encode;
  srcSr: number;
  srcDuration: number;
  busy: boolean;
  onEnc: SetEncode;
}

function fields(enc: Encode) {
  return { base: enc, enc, start: String(enc.start), end: enc.end === 0 ? "" : String(enc.end) };
}

export function ParamPanel({ enc, srcSr, srcDuration, busy, onEnc }: Props) {
  const [edit, setEdit] = useState(() => fields(enc));
  const [rejected, setRejected] = useState<Encode | null>(null);
  const advanced = useRef<HTMLDetailsElement>(null);
  const trimStart = useRef<HTMLInputElement>(null);
  const trimEnd = useRef<HTMLInputElement>(null);
  const pendingFocus = useRef<HTMLInputElement | null>(null);
  const draft = edit.base === enc ? edit : fields(enc);
  const src = sourceSr(srcSr);
  const rate = draft.enc.sr || src;
  const nyquist = Math.floor(rate / 2);
  const bandMin = Math.ceil((7 * rate) / winOf(draft.enc));
  const start = Number(draft.start);
  const end = draft.end === "" ? 0 : Number(draft.end);
  const valid = Number.isFinite(start) && Number.isFinite(end) &&
    start >= 0 && (draft.end === "" || end > 0) && end <= srcDuration && start < (end || srcDuration);
  const bandwidth = draft.enc.fmax >= bandMin && draft.enc.fmax < nyquist ? draft.enc.fmax : 0;
  const next = clampEncode({ ...draft.enc, start, end, fmax: bandwidth }, srcSr);
  const dirty = next.mode !== enc.mode || next.sr !== enc.sr || next.bits !== enc.bits ||
    next.fineness !== enc.fineness || next.fmax !== enc.fmax ||
    next.start !== enc.start || next.end !== enc.end;
  const invalid = rejected === enc;
  const compact = draft.enc.mode === "compact";

  const update = (change: Partial<Encode>) => setEdit({ ...draft, enc: { ...draft.enc, ...change } });
  const focusInvalidTrim = useCallback(() => {
    pendingFocus.current?.focus();
    pendingFocus.current = null;
  }, []);

  return (
    <form className="settings card" aria-labelledby="settings-title" noValidate onSubmit={e => {
      e.preventDefault();
      if (busy) return;
      const badStart = trimStart.current?.validity.badInput;
      const badEnd = trimEnd.current?.validity.badInput;
      if (badStart || badEnd || (dirty && !valid)) {
        setRejected(enc);
        pendingFocus.current = badEnd && !badStart ? trimEnd.current : trimStart.current;
        if (advanced.current?.open) focusInvalidTrim();
        else if (advanced.current) advanced.current.open = true;
        return;
      }
      if (!dirty) return;
      setRejected(null);
      void onEnc(next);
    }}>
      <h2 id="settings-title">{t("settings")}</h2>
      <fieldset disabled={busy}>
        <legend className="sr-only">{t("mode")}</legend>
        <div className="mode-choices">
          <label className="mode-choice">
            <input type="radio" name="png-mode" checked={compact} aria-label={t("compact")} aria-describedby="compact-detail"
              onChange={() => update({ mode: "compact" })} />
            <span>{t("compact")}<small id="compact-detail">{t("compactDetail")}</small></span>
          </label>
          <label className="mode-choice">
            <input type="radio" name="png-mode" checked={!compact} aria-label={t("exact")} aria-describedby="exact-detail"
              onChange={() => update({ mode: "exact" })} />
            <span>{t("exact")}<small id="exact-detail">{t("exactDetail")}</small></span>
          </label>
        </div>
        <Fold label={t("advanced")} className="more" detailsRef={advanced} onOpen={focusInvalidTrim}>
          <div className="params">
            <label>
              {t("sampleRate")}
              <select value={draft.enc.sr} onChange={e => update({ sr: Number(e.currentTarget.value) })}>
                <option value={0}>{t("rateSource")} · {frequency(src)}</option>
                {options(draft.enc.sr, SAMPLE_RATES, SAMPLE_RATES[0]!, src).map(v => (
                  <option key={v} value={v}>{frequency(v)}</option>
                ))}
              </select>
            </label>
            <label>
              {t("window")}
              <select value={draft.enc.fineness} onChange={e => update({ fineness: Number(e.currentTarget.value) as Encode["fineness"] })}>
                {FINENESS.map((f, i) => <option key={f.win} value={i}>{f.win}</option>)}
              </select>
            </label>
            {compact && (
              <>
                <label>
                  {t("depth")}
                  <select value={draft.enc.bits} onChange={e => update({ bits: Number(e.currentTarget.value) })}>
                    {BITS_OPTIONS.map(v => <option key={v} value={v}>{v}</option>)}
                  </select>
                </label>
                <label>
                  {t("band")}
                  <select value={bandwidth}
                    onChange={e => update({ fmax: Number(e.currentTarget.value) })}>
                    <option value={0}>{t("bandFull")}</option>
                    {options(draft.enc.fmax, BAND_LIMITS, bandMin, nyquist).map(v => (
                      <option key={v} value={v}>{frequency(v)}</option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <div className="range-fields">
              <label>
                {t("rangeFromAria")}
                <input ref={trimStart} type="number" inputMode="decimal" min={0} max={srcDuration} step="any"
                  value={draft.start} aria-invalid={invalid || undefined} aria-describedby={invalid ? "trim-error" : undefined}
                  onChange={e => {
                    setEdit({ ...draft, start: e.currentTarget.value });
                    setRejected(null);
                  }} />
              </label>
              <label>
                {t("rangeToAria")}
                <input ref={trimEnd} type="number" inputMode="decimal" min={0} max={srcDuration} step="any"
                  value={draft.end} placeholder={String(Number(srcDuration.toFixed(3)))}
                  aria-invalid={invalid || undefined} aria-describedby={invalid ? "trim-error" : undefined}
                  onChange={e => {
                    setEdit({ ...draft, end: e.currentTarget.value });
                    setRejected(null);
                  }} />
              </label>
            </div>
          </div>
        </Fold>
      </fieldset>

      {invalid && <p className="notice error" id="trim-error" role="alert">{t("errRange")}</p>}

      <div className="actions">
        <button type="submit" className="act" aria-disabled={busy || !dirty}>{t("apply")}</button>
        <button type="button" className="act quiet" aria-disabled={busy || !dirty} onClick={() => {
          if (busy || !dirty) return;
          setEdit(fields(enc));
          setRejected(null);
        }}>{t("discardChanges")}</button>
      </div>
    </form>
  );
}
