import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { t } from "../lib/i18n";
import { bindPointerSeek } from "./pointerSeek";
import type { Raster } from "./raster";

interface Props {
  sheet: Raster;
  timelineRef: RefObject<HTMLInputElement | null>;
  headRef: RefObject<HTMLDivElement | null>;
  onSeek: (ratio: number) => void;
  onScrub: (ratio: number) => void;
  onCancel: () => void;
  disabled?: boolean;
}

const RANGE_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);
const ratio = (input: HTMLInputElement) => input.valueAsNumber / 100;

export function Spectrogram({ sheet, timelineRef, headRef, onSeek, onScrub, onCancel, disabled }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<ReturnType<typeof bindPointerSeek> | null>(null);
  const keyboard = useRef<{ keys: Set<string>; cancelled: boolean } | null>(null);
  const preview = useEffectEvent((value: number) => onScrub(value));
  const commit = useEffectEvent((value: number, focus: boolean) => {
    onSeek(value);
    if (focus) timelineRef.current?.focus({ preventScroll: true });
  });
  const cancel = useEffectEvent(() => onCancel());

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = sheet.width;
    canvas.height = sheet.height;
    canvas.getContext("2d")?.putImageData(new ImageData(sheet.data, sheet.width, sheet.height), 0, 0);
    return () => { canvas.width = canvas.height = 0; };
  }, [sheet]);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || disabled) return;
    const binding = bindPointerSeek(surface, {
      canStart: () => keyboard.current === null,
      preview: value => preview(value),
      commit: (value, focus) => commit(value, focus),
      cancel: () => cancel(),
    });
    pointer.current = binding;
    const events = new AbortController();
    const { signal } = events;
    const reset = () => {
      binding.cancel();
      if (!keyboard.current) return;
      keyboard.current = null;
      cancel();
    };
    window.addEventListener("pagehide", reset, { signal });
    window.addEventListener("blur", reset, { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) reset();
    }, { signal });
    return () => {
      events.abort();
      reset();
      pointer.current = null;
      binding.dispose();
    };
  }, [disabled, sheet]);

  return (
    <div className="spec" ref={surfaceRef}>
      <canvas ref={canvasRef} className="spec-canvas" aria-hidden="true" />
      <div ref={headRef} className="spec-head" aria-hidden="true" />
      <input
        className="spec-track"
        ref={timelineRef}
        type="range"
        aria-label={t("timeline")}
        aria-valuetext="0:00"
        min={0}
        max={100}
        defaultValue={0}
        disabled={disabled}
        onKeyDown={event => {
          if (pointer.current?.active) {
            if (RANGE_KEYS.has(event.key)) event.preventDefault();
            return;
          }
          const current = keyboard.current;
          if (event.key === "Escape" && current) {
            if (!current.cancelled) {
              current.cancelled = true;
              onCancel();
            }
            event.preventDefault();
          } else if (RANGE_KEYS.has(event.key)) {
            if (current?.cancelled) {
              event.preventDefault();
              return;
            }
            if (current) current.keys.add(event.key);
            else {
              keyboard.current = { keys: new Set([event.key]), cancelled: false };
              onScrub(ratio(event.currentTarget));
            }
          }
        }}
        onKeyUp={event => {
          const current = keyboard.current;
          if (!current || !current.keys.delete(event.key) || current.keys.size) return;
          keyboard.current = null;
          if (!current.cancelled) onSeek(ratio(event.currentTarget));
        }}
        onBlur={event => {
          const current = keyboard.current;
          if (!current) return;
          keyboard.current = null;
          if (!current.cancelled) onSeek(ratio(event.currentTarget));
        }}
        onInput={event => {
          if (pointer.current?.active) return;
          const current = keyboard.current;
          if (current?.cancelled) onCancel();
          else if (current) onScrub(ratio(event.currentTarget));
          else onSeek(ratio(event.currentTarget));
        }}
      />
    </div>
  );
}
