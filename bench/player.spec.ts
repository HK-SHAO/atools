import { resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { L, openDemo, test, timeline } from "./browser.ts";

function watchPlayback(delayResume: boolean) {
  const stats = { starts: 0, connected: 0, peak: 0, contexts: 0, waiting: false };
  Reflect.set(window, "playbackStats", stats);
  const Context = window.AudioContext;
  window.AudioContext = class extends Context {
    constructor(options?: AudioContextOptions) {
      super(options);
      stats.contexts++;
    }

    override get state(): AudioContextState {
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

    override createBufferSource() {
      const source = super.createBufferSource();
      const start = source.start.bind(source);
      const disconnect = source.disconnect.bind(source);
      let active = false;
      source.start = (...args) => {
        start(...args);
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
  waiting: boolean;
});

test("seeks by mouse and keyboard without starting a paused track", async ({ page, site }) => {
  await page.addInitScript(watchPlayback, false);
  await openDemo(page, site.url);
  const track = timeline(page);
  const play = page.getByRole("button", { name: L.play, exact: true });
  const pause = page.getByRole("button", { name: L.pause, exact: true });

  const box = (await track.boundingBox())!;
  const middle = box.y + box.height / 2;
  await page.mouse.click(box.x + box.width / 3, middle, { button: "right" });
  await expect(track).toHaveValue("0");

  await track.focus();
  await page.mouse.move(box.x + box.width / 8, middle);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 3, box.y - 10, { steps: 6 });
  await expect.poll(async () => Number(await track.inputValue())).toBeGreaterThan(25);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(track).toHaveValue("0");

  await page.mouse.click(box.x + box.width / 3, middle);
  await expect.poll(async () => Number(await track.inputValue())).toBeGreaterThan(25);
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
  await expect.poll(() => stats(page)).toMatchObject({ connected: 1 });
  await track.click();
  await expect(pause).toBeVisible();
  await expect.poll(() => stats(page)).toMatchObject({ connected: 1, peak: 1 });
  await track.press("End");
  await expect(track).toHaveValue("100");
  await expect(play).toBeVisible();
  await expect.poll(() => stats(page)).toMatchObject({ connected: 0 });

  await page.getByRole("button", { name: L.clear, exact: true }).click();
  await expect(track).toBeHidden();
  await expect.poll(() => stats(page)).toMatchObject({ connected: 0, contexts: 0 });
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
  await expect.poll(() => stats(page)).toMatchObject({ starts: 1, connected: 0, peak: 1 });
  await clear.click();
  await expect.poll(() => stats(page)).toMatchObject({ connected: 0, contexts: 0 });
  expect(errors).toEqual([]);
});
