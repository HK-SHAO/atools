interface SeekHandlers {
  canStart(): boolean;
  preview(ratio: number): void;
  commit(ratio: number, focus: boolean): void;
  cancel(): void;
}

interface Drag {
  id: number;
  type: string;
  startX: number;
  startY: number;
  lastX: number | null;
  seeking: boolean;
  tap: boolean;
  frame: number;
  events: AbortController;
}

const TOUCH_SLOP = 8;

export function bindPointerSeek(surface: HTMLElement, handlers: SeekHandlers) {
  let drag: Drag | null = null;

  function ratio(x: number): number {
    const { left, width } = surface.getBoundingClientRect();
    return width > 0 ? Math.min(1, Math.max(0, (x - left) / width)) : 0;
  }

  function release(): Drag | null {
    const current = drag;
    if (!current) return null;
    drag = null;
    current.events.abort();
    cancelAnimationFrame(current.frame);
    if (surface.hasPointerCapture(current.id)) {
      try {
        surface.releasePointerCapture(current.id);
      } catch {}
    }
    return current;
  }

  function cancel(): void {
    if (release()?.seeking) handlers.cancel();
  }

  function finish(x: number, focus: boolean): void {
    const current = release();
    if (current && (current.seeking || current.tap)) handlers.commit(ratio(current.lastX ?? x), focus);
  }

  function paint(current: Drag): void {
    if (drag !== current) return;
    current.frame = 0;
    handlers.preview(ratio(current.lastX ?? current.startX));
  }

  function move(event: PointerEvent): void {
    const current = drag;
    if (!current || current.id !== event.pointerId) return;
    if (current.type !== "touch" && !(event.buttons & 1)) {
      finish(current.startX, false);
      return;
    }
    if (!current.seeking) {
      const dx = Math.abs(event.clientX - current.startX);
      const dy = Math.abs(event.clientY - current.startY);
      if (Math.max(dx, dy) < TOUCH_SLOP) return;
      current.tap = false;
      if (dx <= dy) return;
      current.seeking = true;
    }
    current.lastX = event.clientX;
    if (!current.frame) current.frame = requestAnimationFrame(() => paint(current));
  }

  function start(event: PointerEvent): void {
    if (drag || !event.isPrimary || event.button !== 0 || !handlers.canStart()) return;
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    const current: Drag = {
      id: event.pointerId,
      type: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      lastX: null,
      seeking: event.pointerType !== "touch",
      tap: true,
      frame: 0,
      events,
    };
    drag = current;
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", end => {
      if (drag?.id === end.pointerId) finish(end.clientX, true);
    }, options);
    window.addEventListener("mouseup", end => {
      if (drag?.type === "mouse" && end.button === 0) finish(end.clientX, true);
    }, options);
    window.addEventListener("pointercancel", end => {
      if (drag?.id === end.pointerId) cancel();
    }, options);
    window.addEventListener("pointerdown", next => {
      if (next.pointerType === drag?.type && (next.isPrimary || next.pointerType === "touch")) cancel();
    }, options);
    window.addEventListener("keydown", key => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      cancel();
    }, options);
    try {
      surface.setPointerCapture(event.pointerId);
    } catch {}
    if (current.seeking) paint(current);
  }

  surface.addEventListener("pointerdown", start);
  return {
    get active() { return drag !== null; },
    cancel,
    dispose() {
      surface.removeEventListener("pointerdown", start);
      cancel();
    },
  };
}
