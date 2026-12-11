import { useLayoutEffect, useRef, useState } from "react";
import { t, type Key } from "../lib/i18n";
import type { Stage } from "./useStudio";

type Kind = NonNullable<Stage>["kind"];
const STAGE_LABEL: Record<Kind, Key> = {
  open: "stageRead",
  demo: "stageDemo",
  convert: "stageConvert",
  restore: "stageRestore",
  refine: "stageRefine",
};

interface Props {
  stage: Stage;
  error: string | null;
  name?: string;
  onCancel: () => void;
}

export function StatusNote({ stage, error, name, onCancel }: Props) {
  const [lastKind, setLastKind] = useState<Kind | null>(null);
  const progress = useRef<HTMLProgressElement>(null);
  const kind = stage?.kind ?? lastKind;
  if (kind !== lastKind) setLastKind(kind);
  const label = kind ? t(STAGE_LABEL[kind]) : "";
  const value = stage?.value;
  const announcement = stage ? label : (kind === "open" || kind === "demo") && name && !error ? t("ready", { name }) : "";

  useLayoutEffect(() => {
    const bar = progress.current;
    if (!bar || value === undefined) return;
    if (value === null) bar.removeAttribute("value");
    else bar.value = value;
  }, [value]);

  return (
    <>
      <span className="sr-only" role="status">{announcement}</span>
      <div className="reveal" data-expanded={!!stage || undefined} inert={!stage}>
        <div>
          <div className="operation card">
            <div className="operation-state">
              <span aria-hidden="true">{label}</span>
              <progress ref={progress} aria-label={label} max={1} />
            </div>
            <button type="button" className="act" onClick={onCancel}>{t("cancel")}</button>
          </div>
        </div>
      </div>
      {error && <p className="notice error" role="alert">{error}</p>}
    </>
  );
}
