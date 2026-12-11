import { useRef } from "react";
import { CREDIT_AUTHOR, CREDIT_NAME } from "../credit";
import { t } from "../lib/i18n";

const REPO = import.meta.env.VITE_SOURCE_URL || "https://github.com/HK-SHAO/atools";
const DSP_PACKAGE = "https://mooncakes.io/docs/HK-SHAO/dsp";

export function About() {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  return (
    <>
      <button type="button" className="act quiet" ref={opener} onClick={() => {
        const modal = dialog.current;
        if (!modal || modal.open) return;
        modal.showModal();
        modal.scrollTop = 0;
        heading.current?.focus({ preventScroll: true });
      }}>
        {t("about")}
      </button>
      <dialog ref={dialog} className="about" aria-labelledby="about-title" onClose={() => {
        if (!dialog.current?.open) opener.current?.focus({ preventScroll: true });
      }}>
        <div className="about-head">
          <h2 id="about-title" ref={heading} tabIndex={-1}>{t("about")}</h2>
          <button type="button" className="act quiet" onClick={() => dialog.current?.close()}>
            {t("close")}
          </button>
        </div>
        <p>{t("aboutSummary")}</p>
        <p>
          {t("credit", { name: CREDIT_NAME })}{" "}
          <a href={CREDIT_AUTHOR.url} target="_blank" rel="noreferrer">{CREDIT_AUTHOR.name}</a>
        </p>
        <div className="actions about-links">
          <a href={REPO} target="_blank" rel="noreferrer">{t("source")}</a>
          <a href={DSP_PACKAGE} target="_blank" rel="noreferrer">{t("dspPackage")}</a>
          {import.meta.env.PROD && (
            <a href={`${import.meta.env.BASE_URL}THIRD_PARTY_LICENSES.md`} target="_blank" rel="noreferrer">{t("licenses")}</a>
          )}
        </div>
      </dialog>
    </>
  );
}
