import { useRef } from "react";
import { COPYRIGHT_YEAR, CREDIT_AUTHOR, PROJECT_LICENSE, PROJECT_LICENSE_URL } from "./credit";
import { t } from "./lib/i18n";
import { About } from "./ui/About";
import { StatusNote } from "./ui/StatusNote";
import { useDragDrop } from "./ui/useDragDrop";
import { useStudio } from "./ui/useStudio";
import { Workbench } from "./ui/Workbench";

export function App() {
  const studio = useStudio();
  const { dragging, handlers } = useDragDrop(studio.open);
  const { project, stage, hint, error } = studio;
  const picker = useRef<HTMLInputElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);

  return (
    <div className="app" data-dragging={dragging || undefined} {...handlers}>
      <div className="shell">
        <header className="head">
          <h1 className="brand">{t("brand")}</h1>
          <div className="toolbar">
            <a className="act quiet" href={`${import.meta.env.BASE_URL}skills/spectrum/SKILL.md`} target="_blank" rel="noopener">
              {t("agentSkill")}
            </a>
            <About />
            <button type="button" className="act primary" ref={openButton} onClick={() => picker.current?.click()}>
              {t("pickFile")}
            </button>
            <input
              ref={picker}
              type="file"
              accept="audio/*,video/mp4,video/quicktime,video/webm,video/x-matroska,image/png,image/jpeg,image/webp,.amr,.ogg,.opus,.flac,.aac,.m4a,.m4b,.m4v,.mp4,.mov,.webm,.mkv,.jpe"
              hidden
              onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void studio.open(file);
              }}
            />
          </div>
        </header>

        <main>
          <StatusNote stage={stage} error={error} name={project?.source.name} onCancel={() => {
            studio.cancel();
            openButton.current?.focus();
          }} />

          {project ? (
            <Workbench
              project={project}
              onEnc={studio.setEnc}
              restore={studio.restore}
              stage={stage}
              hint={hint}
              onClear={() => {
                studio.clear();
                openButton.current?.focus();
              }}
            />
          ) : (
            <section className="welcome card" aria-labelledby="welcome-title">
              <h2 id="welcome-title">{t("dropLead")}</h2>
              <p>{t("dropPrivacy")}</p>
              <button type="button" className="act" disabled={!!stage} onClick={() => {
                openButton.current?.focus();
                void studio.demo();
              }}>
                {t("demo")}
              </button>
            </section>
          )}
        </main>

        <footer className="site-footer">
          <small>
            © {COPYRIGHT_YEAR}{" "}
            <a href={CREDIT_AUTHOR.url} target="_blank" rel="noreferrer">{CREDIT_AUTHOR.name}</a>
          </small>
          <a href={PROJECT_LICENSE_URL} target="_blank" rel="license noreferrer">{PROJECT_LICENSE}</a>
        </footer>
      </div>
    </div>
  );
}
