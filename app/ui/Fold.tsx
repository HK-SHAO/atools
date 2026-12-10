import { useLayoutEffect, useState, type ReactNode, type Ref } from "react";

interface Props {
  label: string;
  className?: string;
  children: ReactNode;
  onOpen?: () => void;
  onClose?: () => void;
  detailsRef?: Ref<HTMLDetailsElement>;
}

export function Fold({ label, className, children, onOpen, onClose, detailsRef }: Props) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (open) onOpen?.();
  }, [open, onOpen]);

  return (
    <details ref={detailsRef} className={className ? `fold ${className}` : "fold"} onToggle={e => {
      const expanded = e.currentTarget.open;
      if (!expanded && e.currentTarget.contains(document.activeElement))
        e.currentTarget.querySelector("summary")?.focus({ preventScroll: true });
      setOpen(expanded);
      if (!expanded) onClose?.();
    }}>
      <summary>
        {label}
        <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </summary>
      <div className="fold-body" inert={!open} aria-hidden={!open || undefined}>{children}</div>
    </details>
  );
}
