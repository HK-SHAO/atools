import { resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { L, openDemo, test, timeline } from "./browser.ts";

function watchPlayback(delayResume: boolean) {
  const stats = { starts: 0, connected: 0, peak: 0, contexts: 0, buffers: 0, waiting: false, startRatio: 0 };
  Reflect.set(window, "playbackStats", stats);
  const Context = window.AudioContext;
  window.AudioContext = class extends Context {
    #interrupted = false;

    constructor(options?: AudioContextOptions) {
      super(options);
      stats.contexts++;
      Reflect.set(window, "interruptPlayback", () => {
        this.#interrupted = true;
        this.dispatchEvent(new Event("statechange"));
        this.#interrupted = false;
      });
    }

    override get state(): AudioContextState {
      if (this.#interrupted) return "interrupted";
      return delayResume ? "suspended" : super.state;
    }

    override async resume() {
      const native = super.resume();
      if (!delayResume) return native;
      delayResume = false;
      stats.waiting = true;
      try {
        await Promise.all([
          native,
          new Promise<void>(done => {
            Reflect.set(window, "releaseResume", done);
          }),
        ]);
      } finally {
        stats.waiting = false;
      }
    }

    override async close() {
      try {
        await super.close();
      } finally {
        stats.contexts--;
      }
    }

    override createBuffer(channels: number, length: number, rate: number) {
      stats.buffers++;
      return super.createBuffer(channels, length, rate);
    }

    override createBufferSource() {
      const source = super.createBufferSource();
      const start = source.start.bind(source);
      const disconnect = source.disconnect.bind(source);
      let active = false;
      source.start = (...args) => {
        start(...args);
        stats.startRatio = (args[1] ?? 0) / (source.buffer?.duration ?? 1);
        active = true;
        stats.starts++;
        stats.connected++;
        stats.peak = Math.max(stats.peak, stats.connected);
      };
      source.disconnect = () => {
        disconnect();
        if (active) stats.connected--;
        active = false;
      };
      return source;
    }
  };
}

const stats = (page: Page) => page.evaluate(() => Reflect.get(window, "playbackStats") as {
  starts: number;
  connected: number;
  peak: number;
  contexts: number;
  buffers: number;
  waiting: boolean;
  startRatio: number;
});

test("seeks by mouse and keyboard without starting a paused track", async ({ page, site }) => {
  await page.addInitScript(watchPlayback, false);
  await openDemo(page, site.url);
  const track = timeline(page);
  const marker = page.locator(".spec-head");
  const play = page.getByRole("button", { name: L.play, exact: true });
  const pause = page.getByRole("button", { name: L.pause, exact: true });

  const box = (await track.boundingBox())!;
  const middle = box.y + box.height / 2;
  await page.mouse.click(box.x + box.width / 3, middle, { button: "right" });
  await expect(track).toHaveValue("0");
  await expect(marker).toHaveCSS("opacity", "0");

  await track.focus();
  await page.mouse.move(box.x + box.width / 8, middle);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 3, box.y - 10, { steps: 6 });
  await expect.poll(async () => Number(await track.inputValue())).toBeGreaterThan(25);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(track).toHaveValue("0");

  await page.mouse.move(box.x + box.width * 0.4, middle);
  await page.mouse.down();
  await expect(track).not.toHaveValue("0");
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  await page.mouse.up();
  await expect(track).toHaveValue("0");

  await page.mouse.click(box.x + box.width / 3, middle);
  await expect.poll(async () => Number(await track.inputValue())).toBeGreaterThan(25);
  await expect(marker).toHaveCSS("mix-blend-mode", "difference");
  await expect(marker).toHaveCSS("opacity", "1");
  const line = (await marker.boundingBox())!;
  expect(Math.abs(line.x + line.width / 2 - (box.x + box.width / 3))).toBeLessThan(1);

  await page.mouse.move(line.x + line.width / 2, middle);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, middle, { steps: 8 });
  await expect(track).toHaveValue("60");
  await page.getByRole("button", { name: L.pickFile }).focus();
  await expect(track).toHaveValue("60");
  await page.mouse.up();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(track).toHaveValue("60");

  await expect(play).toBeVisible();
  expect(await stats(page)).toMatchObject({ starts: 0, contexts: 0 });

  await track.press("Home");
  await expect(track).toHaveValue("0");
  await track.press("ArrowRight");
  await expect.poll(async () => Number(await track.inputValue())).toBeGreaterThan(0);
  await expect(track).toHaveAttribute("aria-valuetext", /^\d+(?:\.\d+)? seconds?$/);
  await expect(play).toBeVisible();
  expect(await stats(page)).toMatchObject({ starts: 0, contexts: 0 });

  await play.press("Space");
  await expect(pause).toBeVisible();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 1, connected: 1 });
  const playingBox = (await track.boundingBox())!;
  await page.mouse.move(playingBox.x + playingBox.width * 0.25, playingBox.y + playingBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(playingBox.x + playingBox.width * 0.65, playingBox.y - 10, { steps: 8 });
  await page.mouse.up();
  await expect(pause).toBeVisible();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 2, connected: 1, peak: 1 });
  expect((await stats(page)).startRatio).toBeCloseTo(0.65, 2);
  await track.press("End");
  await expect(track).toHaveValue("100");
  await expect(marker).toHaveCSS("opacity", "0");
  await expect(play).toBeVisible();
  await expect.poll(() => stats(page)).toMatchObject({ connected: 0 });

  await page.getByRole("button", { name: L.clear, exact: true }).click();
  await expect(track).toBeHidden();
  await expect.poll(() => stats(page)).toMatchObject({ connected: 0, contexts: 0 });
});

test("reuses a paused buffer and releases playback on interruptions and page hide", async ({ page, site }) => {
  await page.addInitScript(watchPlayback, false);
  await openDemo(page, site.url);
  const track = timeline(page);
  const play = page.getByRole("button", { name: L.play, exact: true });
  const pause = page.getByRole("button", { name: L.pause, exact: true });

  await track.press("ArrowRight");
  await play.click();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 1, buffers: 1, connected: 1, contexts: 1 });
  await pause.click();
  await expect.poll(() => stats(page)).toMatchObject({ connected: 0, contexts: 1 });
  const paused = Number(await track.inputValue());

  await play.click();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 2, buffers: 1, connected: 1, contexts: 1 });
  expect(Math.abs((await stats(page)).startRatio * 100 - paused)).toBeLessThanOrEqual(0.5);
  await page.evaluate(() => (Reflect.get(window, "interruptPlayback") as () => void)());
  await expect(play).toBeVisible();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 2, connected: 0, contexts: 0 });

  await play.click();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 3, buffers: 2, connected: 1, contexts: 1 });
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(play).toBeVisible();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 3, connected: 0, contexts: 0 });
  const restored = Number(await track.inputValue());
  expect(restored).toBeGreaterThanOrEqual(paused);

  await play.click();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 4, buffers: 3, connected: 1, contexts: 1, peak: 1 });
  expect(Math.abs((await stats(page)).startRatio * 100 - restored)).toBeLessThanOrEqual(0.5);
});

test("commits a fast drag even when capture or release coordinates are lost", async ({ page, site }) => {
  await openDemo(page, site.url);
  const track = timeline(page);
  const surface = page.locator(".spec");
  await surface.scrollIntoViewIfNeeded();
  await surface.evaluate(element => {
    element.addEventListener("pointerdown", event => Reflect.set(element, "pointerId", (event as PointerEvent).pointerId));
  });
  const box = (await surface.boundingBox())!;
  const x = (ratio: number) => box.x + box.width * ratio;
  const y = box.y + box.height / 2;

  await page.mouse.click(x(0.2), y);
  await expect(track).toHaveValue("20");
  await page.mouse.down();
  await page.mouse.move(x(0.55), y);
  await surface.evaluate(element => {
    const id = Number(Reflect.get(element, "pointerId"));
    if (!element.hasPointerCapture(id)) throw new Error("Expected active pointer capture");
    element.releasePointerCapture(id);
  });
  await page.mouse.move(x(0.75), box.y - 8);
  await page.mouse.up();
  await expect(track).toHaveValue("75");

  await page.mouse.move(x(0.75), y);
  await page.mouse.down();
  await surface.evaluate((element, { initial, positions, y }) => {
    const pointer = { pointerId: Number(Reflect.get(element, "pointerId")), pointerType: "mouse", isPrimary: true, bubbles: true, clientY: y };
    for (const clientX of positions) {
      element.dispatchEvent(new PointerEvent("pointermove", { ...pointer, buttons: 1, clientX }));
    }
    element.dispatchEvent(new PointerEvent("pointerup", { ...pointer, buttons: 0, clientX: initial }));
  }, { initial: x(0.75), positions: [x(0.22), x(0.27), x(0.24)], y });
  await page.mouse.up();
  await expect(track).toHaveValue("24");

  await page.evaluate(() => {
    window.addEventListener("pointerup", event => event.stopImmediatePropagation(), { capture: true, once: true });
  });
  await page.mouse.move(x(0.24), y);
  await page.mouse.down();
  await page.mouse.move(x(0.63), y);
  await page.mouse.up();
  await expect(track).toHaveValue("63");

  await page.evaluate(() => {
    for (const type of ["pointerup", "mouseup"]) {
      window.addEventListener(type, event => event.stopImmediatePropagation(), { capture: true, once: true });
    }
  });
  await page.mouse.down();
  await page.mouse.move(x(0.44), y);
  await page.mouse.up();
  await page.mouse.move(x(0.9), y);
  await expect(track).toHaveValue("44");
  await expect(page.getByRole("button", { name: L.play, exact: true })).toBeVisible();
});

test("drops a pending play on clear and disconnects the next track at its natural end", async ({ page, site }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(watchPlayback, true);
  await openDemo(page, site.url);
  const play = page.getByRole("button", { name: L.play, exact: true });
  const clear = page.getByRole("button", { name: L.clear, exact: true });
  await play.click();
  await expect.poll(() => stats(page)).toMatchObject({ waiting: true, starts: 0 });
  await clear.click();
  await expect(timeline(page)).toBeHidden();
  await expect.poll(() => stats(page)).toMatchObject({ connected: 0, contexts: 0 });
  await page.evaluate(() => {
    const release = Reflect.get(window, "releaseResume") as () => void;
    release();
  });
  await expect.poll(() => stats(page)).toMatchObject({ waiting: false, starts: 0 });

  await page.locator('input[type="file"]').setInputFiles(resolve(import.meta.dirname, "../fixtures/tone.wav"));
  const track = timeline(page);
  await expect(track).toBeVisible();
  await play.click();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 1, connected: 1 });
  await expect(play).toBeVisible();
  await expect(track).toHaveValue("100");
  await expect(page.locator(".spec-head")).toHaveCSS("opacity", "0");
  await expect.poll(() => stats(page)).toMatchObject({ starts: 1, connected: 0, peak: 1 });
  await clear.click();
  await expect.poll(() => stats(page)).toMatchObject({ connected: 0, contexts: 0 });
  expect(errors).toEqual([]);
});

test("releases a stalled audio device and accepts a new playback request", async ({ page, site }) => {
  await page.clock.install();
  await page.addInitScript(watchPlayback, true);
  await openDemo(page, site.url);
  const play = page.getByRole("button", { name: L.play, exact: true });
  await play.click();
  await expect.poll(() => stats(page)).toMatchObject({ waiting: true, contexts: 1, starts: 0 });
  await page.clock.fastForward(6_000);
  await expect(page.getByRole("alert")).toHaveText(L.errPlay);
  await expect.poll(() => stats(page)).toMatchObject({ contexts: 0, connected: 0, starts: 0 });

  await play.click();
  await expect(page.getByRole("alert")).toBeHidden();
  await expect.poll(() => stats(page)).toMatchObject({ starts: 1, connected: 1, contexts: 1 });
  await page.evaluate(() => (Reflect.get(window, "releaseResume") as () => void)());
  await expect.poll(() => stats(page)).toMatchObject({ waiting: false, starts: 1, peak: 1 });
});
