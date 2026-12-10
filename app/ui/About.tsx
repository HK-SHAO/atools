import { useRef } from "react";
import { CREDIT_AUTHOR, CREDIT_NAME } from "../credit";
import { t } from "../lib/i18n";

const REPO = "https://github.com/HK-SHAO/atools";

export function About() {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button type="button" className="act quiet" onClick={() => {
        dialog.current?.showModal();
        close.current?.focus();
      }}>
        {t("about")}
      </button>
      <dialog ref={dialog} className="about" aria-labelledby="about-title">
        <h2 id="about-title">{t("about")}</h2>
        <p>{t("aboutSummary")}</p>
        <p>{t("aboutModes")}</p>
        <p className="muted">
          {t("credit", { name: CREDIT_NAME })}{" "}
          <a href={CREDIT_AUTHOR.url} target="_blank" rel="noreferrer">{CREDIT_AUTHOR.name}</a>
        </p>
        <div className="about-foot">
          <a href={REPO} target="_blank" rel="noreferrer">{t("source")}</a>
          <button type="button" className="act" ref={close} onClick={() => dialog.current?.close()}>
            {t("close")}
          </button>
        </div>
      </dialog>
    </>
  );
}
