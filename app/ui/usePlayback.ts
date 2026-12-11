import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Samples } from "../lib/arrays";
import { LANG, t } from "../lib/i18n";
import { SR_MAX, SR_MIN } from "../lib/params";
import type { Meta, Spectrum } from "../lib/spectrum";

const AUDIO_RESUME_TIMEOUT = 5_000;

const shortTime = new Intl.NumberFormat(LANG, {
  style: "unit", unit: "second", unitDisplay: "narrow",
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const spokenTime = new Intl.NumberFormat(LANG, {
  style: "unit", unit: "second", unitDisplay: "long", maximumFractionDigits: 3,
});

export function clock(seconds: number, duration = seconds): string {
  const safe = Math.max(0, seconds);
  if (duration < 10) return shortTime.format(safe);
  const m = String(Math.floor(safe / 60)).padStart(String(Math.floor(duration / 60)).length, "0");
  const s = Math.floor(safe % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

interface Session {
  context: AudioContext;
  finishStart: (() => void) | null;
  clip: AudioBuffer | null;
  node: AudioBufferSourceNode | null;
  from: number;
  started: number;
  frame: number;
}

interface PlaybackBuffer {
  pcm: Samples;
  clip: AudioBuffer;
}

function disconnect(session: Session, ended = false): void {
  cancelAnimationFrame(session.frame);
  session.frame = 0;
  const node = session.node;
  session.node = null;
  if (!node) return;
  node.onended = null;
  if (!ended) node.stop();
  node.disconnect();
}

export function usePlayback(
  spec: Spectrum,
  audio: Samples | null,
  prepare: () => Promise<Samples | null>,
  blocked = false,
) {
  const { meta } = spec;
  const duration = meta.samples / meta.sr;
  const [playing, setPlaying] = useState<Meta | null>(null);
  const [failed, setFailed] = useState<Meta | null>(null);
  const [wasBlocked, setWasBlocked] = useState(blocked);
  const context = useRef<AudioContext | null>(null);
  const buffer = useRef<PlaybackBuffer | null>(null);
  const active = useRef<Session | null>(null);
  const position = useRef(0);
  const preview = useRef(false);
  const timelineRef = useRef<HTMLInputElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);

  const paint = useCallback((seconds: number) => {
    const progress = duration > 0 ? Math.min(1, Math.max(0, seconds / duration)) : 0;
    const text = clock(Math.min(seconds, duration), duration);
    const head = headRef.current;
    head?.style.setProperty("--position", String(progress));
    const time = timeRef.current;
    if (time && time.textContent !== text) time.textContent = text;
    const timeline = timelineRef.current;
    if (!timeline) return;
    const step = Math.round(progress * 100);
    const value = String(step);
    if (timeline.value !== value) timeline.value = value;
    const spoken = duration < 60 ? spokenTime.format(step * duration / 100) : text;
    if (timeline.getAttribute("aria-valuetext") !== spoken) timeline.setAttribute("aria-valuetext", spoken);
  }, [duration]);

  const elapsed = useCallback(() => {
    const session = active.current;
    return session?.node
      ? Math.min(duration, session.from + session.context.currentTime - session.started)
      : position.current;
  }, [duration]);

  const stop = useCallback((release = false, ended = false) => {
    const session = active.current;
    active.current = null;
    const pending = session !== null && session.clip === null;
    if (session) {
      session.context.onstatechange = null;
      session.finishStart?.();
      disconnect(session, ended);
      session.clip = null;
    }
    const current = context.current;
    if (!current) return;
    if (release || pending) {
      context.current = null;
      buffer.current = null;
      void current.close().catch(() => {});
    } else if (session) {
      void current.suspend().catch(() => {
        if (context.current !== current || active.current) return;
        context.current = null;
        buffer.current = null;
        void current.close().catch(() => {});
      });
    }
  }, []);

  const pause = useCallback((release = false) => {
    position.current = elapsed();
    stop(release);
    if (!preview.current) paint(position.current);
    setPlaying(null);
  }, [elapsed, paint, stop]);

  useLayoutEffect(() => {
    position.current = 0;
    preview.current = false;
    paint(0);

    const hide = () => {
      preview.current = false;
      pause(true);
    };
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      stop(true);
    };
  }, [spec, paint, pause, stop]);

  useLayoutEffect(() => {
    if (!blocked) return;
    position.current = elapsed();
    preview.current = false;
    stop(true);
    paint(position.current);
  }, [blocked, elapsed, paint, stop]);

  if (blocked !== wasBlocked) {
    setWasBlocked(blocked);
    if (blocked) {
      setPlaying(null);
      setFailed(null);
    }
  }

  const fail = useCallback(() => {
    stop(true);
    setPlaying(null);
    setFailed(meta);
    if (!preview.current) paint(position.current);
  }, [meta, paint, stop]);

  const play = useCallback((session: Session, clip: AudioBuffer) => {
    const node = session.context.createBufferSource();
    const from = Math.min(position.current, (clip.length - 1) / meta.sr);
    const rate = meta.sr / clip.sampleRate;
    try {
      node.buffer = clip;
      node.playbackRate.value = rate;
      node.connect(session.context.destination);
      node.start(0, from * rate);
    } catch (error) {
      node.disconnect();
      throw error;
    }
    session.node = node;
    session.from = from;
    session.started = session.context.currentTime;
    node.onended = () => {
      if (active.current !== session || session.node !== node) return;
      stop(false, true);
      position.current = duration;
      setPlaying(null);
      if (!preview.current) paint(duration);
    };
    const track = () => {
      if (active.current !== session || session.node !== node) return;
      if (!preview.current) paint(elapsed());
      session.frame = requestAnimationFrame(track);
    };
    session.frame = requestAnimationFrame(track);
  }, [duration, elapsed, meta.sr, paint, stop]);

  const start = useCallback(async () => {
    if (blocked || duration <= 0) return;
    if (position.current >= duration) position.current = 0;
    setFailed(null);
    if (!preview.current) paint(position.current);

    let session: Session;
    try {
      const current = context.current ??= new AudioContext();
      session = { context: current, finishStart: null, clip: null, node: null, from: 0, started: 0, frame: 0 };
    } catch {
      fail();
      return;
    }
    active.current = session;
    setPlaying(meta);
    session.context.onstatechange = () => {
      if (active.current !== session) return;
      const state = session.context.state;
      if (state === "interrupted" || state === "closed") pause(true);
    };
    const cancelled = new Promise<null>(resolve => {
      session.finishStart = () => resolve(null);
    });
    try {
      const resume = session.context.resume().then(() => true, () => false);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<false>(resolve => {
        timeout = setTimeout(() => resolve(false), AUDIO_RESUME_TIMEOUT);
      });
      const running = Promise.race([resume, expired, cancelled]).then(resumed => {
        clearTimeout(timeout);
        if (resumed === false && active.current === session) fail();
        return resumed;
      });
      const pcm = audio ?? await Promise.race([prepare(), cancelled]);
      if (active.current !== session) return;
      if (!pcm?.length) {
        stop(true);
        setPlaying(null);
        return;
      }
      const resumed = await running;
      if (active.current !== session || !resumed) return;

      if (buffer.current?.pcm !== pcm) {
        const rate = Math.min(SR_MAX, Math.max(SR_MIN, meta.sr));
        const clip = session.context.createBuffer(1, pcm.length, rate);
        clip.copyToChannel(pcm, 0);
        buffer.current = { pcm, clip };
      }
      session.clip = buffer.current.clip;
      play(session, session.clip);
    } catch {
      if (active.current === session) fail();
    } finally {
      session.finishStart?.();
      session.finishStart = null;
    }
  }, [audio, blocked, duration, fail, meta, paint, pause, play, prepare, stop]);

  const toggle = useCallback(() => {
    if (blocked) return;
    if (!active.current) {
      void start();
      return;
    }
    pause();
  }, [blocked, pause, start]);

  const scrub = useCallback((ratio: number) => {
    if (blocked) return;
    preview.current = true;
    paint(ratio * duration);
  }, [blocked, duration, paint]);

  const cancelScrub = useCallback(() => {
    preview.current = false;
    paint(elapsed());
  }, [elapsed, paint]);

  const seek = useCallback((ratio: number) => {
    if (blocked) return;
    preview.current = false;
    const at = Math.min(1, Math.max(0, ratio)) * duration;
    position.current = at;
    paint(at);

    const session = active.current;
    if (!session) return;
    if (at >= duration) {
      stop();
      setPlaying(null);
    } else if (session.clip) {
      disconnect(session);
      try {
        play(session, session.clip);
      } catch {
        fail();
      }
    }
  }, [blocked, duration, fail, paint, play, stop]);

  return {
    playing: !blocked && playing === meta,
    error: failed === meta ? t("errPlay") : null,
    toggle, seek, scrub, cancelScrub, timelineRef, headRef, timeRef,
  };
}
