import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Samples } from "../lib/arrays";
import type { LossRow } from "../lib/audit";
import { t } from "../lib/i18n";
import { Aborted, type Meta, type Spectrum } from "../lib/spectrum";
import { createScope } from "./pipeline";

type Finding = { meta: Meta } & (
  | { kind: "checking"; id: symbol; progress: number }
  | { kind: "done"; rows: LossRow[] }
  | { kind: "error" }
);

export function useAudit(
  pcm: Samples | null,
  spec: Spectrum,
  image: Blob | null,
  name: string,
  busy: boolean,
  cached: Samples | null,
) {
  const [io] = useState(createScope);
  const [finding, setFinding] = useState<Finding | null>(null);
  const pending = useRef<symbol | null>(null);
  const mounted = useRef(false);

  const stop = useCallback(() => {
    if (!pending.current) return;
    pending.current = null;
    io.cancel(true);
  }, [io]);

  useLayoutEffect(() => {
    mounted.current = true;
    window.addEventListener("pagehide", stop);
    return () => {
      mounted.current = false;
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [stop]);

  useLayoutEffect(() => stop, [spec, busy, stop]);

  const cancel = useCallback(() => {
    stop();
    setFinding(value => value?.kind === "checking" ? null : value);
  }, [stop]);

  const check = useCallback(async () => {
    if (busy || pending.current || !pcm || !image) return;
    const id = Symbol();
    const meta = spec.meta;
    pending.current = id;
    setFinding({ kind: "checking", meta, id, progress: 0 });
    try {
      const rows = await io.audit(pcm, spec, image, name, value => {
        if (pending.current !== id) return;
        const progress = Math.round(value * 100) / 100;
        setFinding(current => current?.kind === "checking" && current.id === id && current.progress !== progress
          ? { ...current, progress }
          : current);
      }, cached);
      if (pending.current === id) setFinding({ kind: "done", meta, rows });
    } catch (error) {
      if (pending.current === id && !(error instanceof Aborted))
        setFinding({ kind: "error", meta });
    } finally {
      if (pending.current === id) pending.current = null;
      if (mounted.current)
        setFinding(current => current?.kind === "checking" && current.id === id ? null : current);
    }
  }, [busy, cached, image, io, name, pcm, spec]);

  const result = finding?.meta === spec.meta ? finding : null;
  return {
    loss: result?.kind === "done" ? result.rows : null,
    error: result?.kind === "error" ? t("errAudit") : null,
    checking: result?.kind === "checking" && !busy,
    progress: result?.kind === "checking" ? result.progress : 0,
    check,
    cancel,
  };
}
