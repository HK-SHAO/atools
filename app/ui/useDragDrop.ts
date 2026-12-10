import { useEffect, useMemo, useState, type DragEvent } from "react";

interface Handlers {
  onDragOver: (e: DragEvent<HTMLDivElement>) => void;
  onDragLeave: (e: DragEvent<HTMLDivElement>) => void;
  onDrop: (e: DragEvent<HTMLDivElement>) => void;
}

export function useDragDrop(
  onFile: (file: File) => void,
): { dragging: boolean; handlers: Handlers } {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const reset = () => setDragging(false);
    window.addEventListener("blur", reset);
    return () => window.removeEventListener("blur", reset);
  }, []);

  const handlers = useMemo<Handlers>(
    () => ({
      onDragOver: e => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      },
      onDragLeave: e => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
          setDragging(false);
      },
      onDrop: e => {
        setDragging(false);
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file) onFile(file);
      },
    }),
    [onFile],
  );

  return { dragging, handlers };
}
