import { expect } from "@playwright/test";
import { L, openDemo, test, timeline } from "./browser.ts";

test.use({ basePath: "/tools/spectrum/", viewport: { width: 320, height: 640 } });

test("seeks and controls playback by touch in a narrow viewport", async ({ page, site }) => {
  await openDemo(page, site.url);
  const track = timeline(page);
  const play = page.getByRole("button", { name: L.play, exact: true });
  const pause = page.getByRole("button", { name: L.pause, exact: true });
  const time = page.locator(".time");
  const clear = page.getByRole("button", { name: L.clear, exact: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  const initialReadout = await time.innerText();
  await page.locator(".spec").tap({ position: { x: 45, y: 30 } });
  await expect(track).not.toHaveValue("0");
  await expect(time).not.toHaveText(initialReadout);
  await play.scrollIntoViewIfNeeded();
  const button = (await play.boundingBox())!;
  const readout = (await time.boundingBox())!;
  const trailing = (await clear.boundingBox())!;
  expect(readout.x).toBeGreaterThanOrEqual(button.x + button.width);
  expect(trailing.x).toBeGreaterThanOrEqual(readout.x + readout.width);
  expect(Math.abs(readout.y + readout.height / 2 - button.y - button.height / 2)).toBeLessThanOrEqual(1);
  expect(Math.abs(trailing.y + trailing.height / 2 - button.y - button.height / 2)).toBeLessThanOrEqual(1);

  await play.tap();
  await expect(pause).toBeVisible();
  expect(await pause.boundingBox()).toEqual(button);
  expect(await time.boundingBox()).toEqual(readout);
  await pause.tap();
  await expect(play).toBeVisible();
});

test("keeps navigation and dialog focus usable at 200% text size", async ({ page, site }) => {
  await page.goto(site.url);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
    document.body.style.fontFamily = "monospace";
    document.body.style.letterSpacing = "0.08em";
  });
  const header = page.getByRole("banner");
  const skill = header.getByRole("link", { name: L.agentSkill, exact: true });
  const about = header.getByRole("button", { name: L.about, exact: true });
  const open = header.getByRole("button", { name: L.pickFile, exact: true });
  const bounds = [];
  for (const control of [skill, about, open]) {
    await expect(control).toBeInViewport({ ratio: 1 });
    const box = (await control.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    for (const other of bounds) {
      const crossesX = box.x < other.x + other.width && other.x < box.x + box.width;
      const crossesY = box.y < other.y + other.height && other.y < box.y + box.height;
      expect(crossesX && crossesY).toBe(false);
    }
    bounds.push(box);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.setViewportSize({ width: 568, height: 320 });
  await about.tap();
  const dialog = page.getByRole("dialog", { name: L.about });
  const heading = dialog.getByRole("heading", { name: L.about });
  const dsp = dialog.getByRole("link", { name: L.dspPackage, exact: true });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(heading).toBeFocused();
  await expect(dsp).toHaveAttribute("href", "https://mooncakes.io/docs/HK-SHAO/dsp");
  expect(await dialog.evaluate(el => ({ scroll: el.scrollTop, overflow: el.scrollWidth - el.clientWidth })))
    .toEqual({ scroll: 0, overflow: 0 });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(about).toBeFocused();

  await page.setViewportSize({ width: 320, height: 640 });
  const footer = page.getByRole("contentinfo");
  await expect(footer).toContainText("© 2026 烧风 HK-SHAO");
  const license = footer.getByRole("link", { name: "GPL-3.0-only", exact: true });
  await license.scrollIntoViewIfNeeded();
  await expect(license).toBeInViewport({ ratio: 1 });
  expect((await license.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("commits a horizontal touch scrub, handles cancellation, and allows vertical scrolling", async ({ browserName, context, page, site }) => {
  test.skip(browserName !== "chromium", "Playwright exposes continuous trusted touch input through Chromium CDP");
  await openDemo(page, site.url);
  const track = timeline(page);
  await track.scrollIntoViewIfNeeded();
  const box = (await track.boundingBox())!;
  const y = box.y + 20;
  const cdp = await context.newCDPSession(page);
  const touch = (
    type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
    ...touchPoints: { x: number; y: number; id?: number }[]
  ) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  try {
    await touch("touchStart", { x: box.x + 30, y });
    await touch("touchMove", { x: box.x + box.width / 2, y });
    await touch("touchEnd");
    await expect(track).toHaveValue("50");
    const before = await track.inputValue();

    await touch("touchStart", { x: box.x + 30, y });
    expect(await track.inputValue()).toBe(before);
    await touch("touchMove", { x: box.x + box.width / 3, y });
    await expect(track).not.toHaveValue(before);
    await touch("touchCancel");
    await expect(track).toHaveValue(before);
    await expect(page.getByRole("button", { name: L.play, exact: true })).toBeVisible();

    const first = { x: box.x + 30, y, id: 1 };
    const second = { x: box.x + box.width * 0.75, y, id: 2 };
    await touch("touchStart", first);
    await touch("touchStart", first, second);
    await touch("touchEnd");
    await expect(track).toHaveValue(before);

    await page.locator("details.more > summary").tap();
    await page.setViewportSize({ width: 320, height: 460 });
    await track.scrollIntoViewIfNeeded();
    const viewportTrack = (await track.boundingBox())!;
    const scroll = () => page.evaluate(() => window.scrollY);
    const start = await scroll();
    const x = viewportTrack.x + viewportTrack.width / 2;
    const from = viewportTrack.y + viewportTrack.height * 0.8;
    await touch("touchStart", { x, y: from });
    expect(await track.inputValue()).toBe(before);
    for (const offset of [25, 50, 90]) {
      await touch("touchMove", { x, y: from - offset });
    }
    await touch("touchEnd");
    await expect.poll(scroll).toBeGreaterThan(start);
    await expect(track).toHaveValue(before);
  } finally {
    await cdp.detach();
  }
});
