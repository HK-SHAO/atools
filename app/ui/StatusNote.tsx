import { t } from "../lib/i18n";
import type { Stage } from "./useStudio";

interface Props {
  stage: Stage;
  error: string | null;
  name?: string;
  onCancel: () => void;
}

export function StatusNote({ stage, error, name, onCancel }: Props) {
  const label = stage?.label ?? (name && !error ? t("ready", { name }) : "");
  return (
    <>
      <span className="sr-only" role="status">{label}</span>
      <div className="operation-dock" data-active={stage ? "" : undefined} inert={!stage} aria-hidden={!stage || undefined}>
        <div>
          <div className="operation card">
            <div className="operation-state">
              <span aria-hidden="true">{label}</span>
              <progress aria-label={stage?.label} max={1} value={stage?.value ?? undefined} />
            </div>
            <button type="button" className="act" onClick={onCancel}>{t("cancel")}</button>
          </div>
        </div>
      </div>
      {error && <p className="notice error" role="alert">{error}</p>}
    </>
  );
}
