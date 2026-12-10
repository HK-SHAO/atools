import { useLayoutEffect, useRef, type PointerEvent, type RefObject } from "react";
import { t } from "../lib/i18n";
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

type Gesture =
  | { pointer: number; cancelled: boolean; frame: number; x: number }
  | { keys: Set<string>; cancelled: boolean };

const RANGE_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);
const ratio = (input: HTMLInputElement) => input.valueAsNumber / 100;

function pointerRatio(input: HTMLInputElement, x: number): number {
  const { left, width } = input.getBoundingClientRect();
  return width > 0 ? Math.min(1, Math.max(0, (x - left) / width)) : 0;
}

export function Spectrogram({ sheet, timelineRef, headRef, onSeek, onScrub, onCancel, disabled }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<Gesture | null>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = sheet.width;
    canvas.height = sheet.height;
    canvas.getContext("2d")?.putImageData(new ImageData(sheet.data, sheet.width, sheet.height), 0, 0);
    return () => { canvas.width = canvas.height = 0; };
  }, [sheet]);

  useLayoutEffect(() => {
    const input = timelineRef.current;
    return () => {
      const current = gesture.current;
      gesture.current = null;
      if (current && "pointer" in current) {
        cancelAnimationFrame(current.frame);
        if (input?.hasPointerCapture(current.pointer)) input.releasePointerCapture(current.pointer);
      }
    };
  }, [disabled, sheet, timelineRef]);

  const cancelPointer = (event: PointerEvent<HTMLInputElement>) => {
    const current = gesture.current;
    if (!current || !("pointer" in current) || current.pointer !== event.pointerId) return;
    gesture.current = null;
    cancelAnimationFrame(current.frame);
    onCancel();
  };

  return (
    <div className="spec">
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
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          if (gesture.current && "pointer" in gesture.current) return;
          const input = event.currentTarget;
          gesture.current = { pointer: event.pointerId, cancelled: false, frame: 0, x: event.clientX };
          input.focus({ preventScroll: true });
          input.setPointerCapture(event.pointerId);
          onScrub(pointerRatio(input, event.clientX));
        }}
        onPointerMove={event => {
          const current = gesture.current;
          if (!current || !("pointer" in current) || current.pointer !== event.pointerId || current.cancelled) return;
          current.x = event.clientX;
          if (current.frame) return;
          const input = event.currentTarget;
          current.frame = requestAnimationFrame(() => {
            current.frame = 0;
            if (gesture.current === current && !current.cancelled) onScrub(pointerRatio(input, current.x));
          });
        }}
        onPointerUp={event => {
          const current = gesture.current;
          if (!current || !("pointer" in current) || current.pointer !== event.pointerId) return;
          gesture.current = null;
          cancelAnimationFrame(current.frame);
          if (current.cancelled) onCancel();
          else onSeek(pointerRatio(event.currentTarget, event.clientX));
        }}
        onPointerCancel={cancelPointer}
        onLostPointerCapture={cancelPointer}
        onKeyDown={event => {
          const current = gesture.current;
          if (event.key === "Escape" && current) {
            current.cancelled = true;
            if ("pointer" in current) cancelAnimationFrame(current.frame);
            onCancel();
            event.preventDefault();
          } else if (RANGE_KEYS.has(event.key)) {
            if (current && "pointer" in current) {
              event.preventDefault();
              return;
            }
            if (current) current.keys.add(event.key);
            else {
              gesture.current = { keys: new Set([event.key]), cancelled: false };
              onScrub(ratio(event.currentTarget));
            }
          }
        }}
        onKeyUp={event => {
          const current = gesture.current;
          if (!current || !("keys" in current) || !current.keys.delete(event.key) || current.keys.size) return;
          gesture.current = null;
          if (current.cancelled) onCancel();
          else onSeek(ratio(event.currentTarget));
        }}
        onBlur={event => {
          const current = gesture.current;
          if (!current) return;
          if ("pointer" in current) {
            current.cancelled = true;
            cancelAnimationFrame(current.frame);
            onCancel();
          } else {
            gesture.current = null;
            if (current.cancelled) onCancel();
            else onSeek(ratio(event.currentTarget));
          }
        }}
        onInput={event => {
          const current = gesture.current;
          if (current?.cancelled) onCancel();
          else if (current) onScrub(ratio(event.currentTarget));
          else onSeek(ratio(event.currentTarget));
        }}
      />
    </div>
  );
}
