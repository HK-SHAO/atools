import { expect } from "@playwright/test";
import { L, openDemo, test, timeline } from "./browser.ts";

test.use({ basePath: "/tools/spectrum/", viewport: { width: 320, height: 640 } });

test("fits a narrow viewport and separates touch seeking from playback", async ({ page, site }) => {
  await openDemo(page, site.url);
  const track = timeline(page);
  expect(await page.locator(".app").evaluate(app => ({
    width: document.documentElement.clientWidth,
    overflow: app.scrollWidth - app.clientWidth,
  }))).toEqual({ width: 320, overflow: 0 });

  await track.tap({ position: { x: 45, y: 30 } });
  await expect.poll(async () => Number(await track.inputValue())).toBeGreaterThan(0);
  const play = page.getByRole("button", { name: L.play, exact: true });
  const pause = page.getByRole("button", { name: L.pause, exact: true });
  await expect(play).toBeVisible();
  await play.tap();
  await expect(pause).toBeVisible();
  await pause.tap();
  await expect(play).toBeVisible();

  await page.locator("details.more > summary").tap();
  await expect(page.getByRole("combobox", { name: L.sampleRate })).toBeVisible();
  const clipped = await page.locator("details.more").evaluate(card =>
    Array.from(card.querySelectorAll("button, input, select, summary")).filter(control => {
      const { left, right } = control.getBoundingClientRect();
      return left < 0 || right > window.innerWidth;
    }).map(control => control.getAttribute("aria-label") ?? control.textContent),
  );
  expect(clipped).toEqual([]);

  await page.getByRole("button", { name: L.about }).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: L.close, exact: true }).tap();
  await expect(dialog).toBeHidden();
});

test("cancels a touch scrub and allows vertical scrolling over the timeline", async ({ browserName, context, page, site }) => {
  test.skip(browserName !== "chromium", "Playwright exposes continuous trusted touch input through Chromium CDP");
  await openDemo(page, site.url);
  const track = timeline(page);
  await track.scrollIntoViewIfNeeded();
  const box = (await track.boundingBox())!;
  const y = box.y + 20;
  const before = await track.inputValue();
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart", touchPoints: [{ x: box.x + 30, y }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ x: box.x + box.width / 3, y }],
    });
    await expect(track).not.toHaveValue(before);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await expect(track).toHaveValue(before);
    await expect(page.getByRole("button", { name: L.play, exact: true })).toBeVisible();

    await page.locator("details.more > summary").tap();
    await page.setViewportSize({ width: 320, height: 460 });
    await track.scrollIntoViewIfNeeded();
    const viewportTrack = (await track.boundingBox())!;
    const scroll = () => page.locator(".app").evaluate(app => app.scrollTop + window.scrollY);
    const start = await scroll();
    const x = viewportTrack.x + viewportTrack.width / 2;
    const from = viewportTrack.y + viewportTrack.height * 0.8;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from }] });
    for (const offset of [25, 50, 90]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: from - offset }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(scroll).toBeGreaterThan(start);
    await expect(track).toHaveValue(before);
  } finally {
    await cdp.detach();
  }
});
