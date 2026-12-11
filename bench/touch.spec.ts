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

  const saveWav = page.getByRole("button", { name: L.saveAudio, exact: true });
  const exports = await page.locator(".exports > button").evaluateAll(buttons => {
    const bounds = buttons.map(button => button.getBoundingClientRect());
    return { count: bounds.length, rows: new Set(bounds.map(box => box.y)).size, height: Math.min(...bounds.map(box => box.height)) };
  });
  expect(exports).toMatchObject({ count: 2, rows: 1 });
  expect(exports.height).toBeGreaterThanOrEqual(44);
  const download = page.waitForEvent("download");
  await saveWav.tap();
  expect((await download).suggestedFilename()).toMatch(/\.wav$/);

  await page.locator(".spec").tap({ position: { x: 45, y: 30 } });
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

  await page.setViewportSize({ width: 667, height: 375 });
  await page.getByRole("button", { name: L.about }).tap();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: L.close, exact: true }).tap();
  await expect(dialog).toBeHidden();
  await expect(saveWav).toBeInViewport({ ratio: 1 });
});

test("keeps navigation and dialog focus usable at 200% text size", async ({ page, site }) => {
  await page.goto(site.url);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const header = page.getByRole("banner");
  const skill = header.getByRole("link", { name: L.agentSkill, exact: true });
  const about = header.getByRole("button", { name: L.about, exact: true });
  const open = header.getByRole("button", { name: L.pickFile, exact: true });
  for (const control of [skill, about, open]) {
    await expect(control).toBeInViewport({ ratio: 1 });
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  const skillBox = (await skill.boundingBox())!;
  const aboutBox = (await about.boundingBox())!;
  expect(aboutBox.x).toBeGreaterThanOrEqual(skillBox.x + skillBox.width);
  expect(Math.abs(aboutBox.y - skillBox.y)).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 568, height: 320 });
  await about.tap();
  const dialog = page.getByRole("dialog", { name: L.about });
  const heading = dialog.getByRole("heading", { name: L.about });
  await expect(heading).toBeInViewport({ ratio: 1 });
  await expect(heading).toBeFocused();
  expect(await dialog.evaluate(el => ({ scroll: el.scrollTop, overflow: el.scrollWidth - el.clientWidth })))
    .toEqual({ scroll: 0, overflow: 0 });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(about).toBeFocused();
});

test("reflows phase verification at 200% text size", async ({ page, site }) => {
  await openDemo(page, site.url);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.getByRole("radio", { name: L.exact }).check();
  await page.getByRole("button", { name: L.apply, exact: true }).tap();
  await expect(page.getByText(L.storeExact, { exact: true })).toBeVisible();
  await page.locator(".quality > summary").tap();
  await page.getByRole("button", { name: L.verify, exact: true }).tap();
  const table = page.getByRole("table", { name: L.quality });
  await expect(table.getByRole("rowheader", { name: L.case, exact: true })).toBeVisible();
  const reflow = () => table.evaluate(element => ({
    fontSize: getComputedStyle(document.documentElement).fontSize,
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    tableOverflow: Math.ceil(element.getBoundingClientRect().right - element.parentElement!.getBoundingClientRect().right),
    choiceOverflow: Array.from(document.querySelectorAll(".mode-choices, .mode-choice"))
      .some(choice => choice.scrollWidth > choice.clientWidth),
  }));
  const fits = { fontSize: "32px", pageOverflow: 0, tableOverflow: 0, choiceOverflow: false };
  expect(await reflow()).toEqual(fits);
  await page.evaluate(() => { document.body.style.fontFamily = "monospace"; });
  expect(await reflow()).toEqual(fits);

  await page.locator(".more > summary").tap();
  const start = await page.getByRole("spinbutton", { name: L.rangeFromAria }).boundingBox();
  const end = await page.getByRole("spinbutton", { name: L.rangeToAria }).boundingBox();
  expect(end!.y).toBeGreaterThanOrEqual(start!.y + start!.height);

  await page.setViewportSize({ width: 844, height: 390 });
  const preview = (await page.locator(".preview").boundingBox())!;
  const settings = (await page.locator(".settings").boundingBox())!;
  const spectrum = (await timeline(page).boundingBox())!;
  expect(settings.y).toBeGreaterThanOrEqual(preview.y + preview.height);
  expect(spectrum.width).toBeGreaterThan(700);
  expect(await reflow()).toEqual(fits);
});

test("commits a horizontal touch scrub, handles cancellation, and allows vertical scrolling", async ({ browserName, context, page, site }) => {
  test.skip(browserName !== "chromium", "Playwright exposes continuous trusted touch input through Chromium CDP");
  await openDemo(page, site.url);
  const track = timeline(page);
  await track.scrollIntoViewIfNeeded();
  const box = (await track.boundingBox())!;
  const y = box.y + 20;
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart", touchPoints: [{ x: box.x + 30, y }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ x: box.x + box.width / 2, y }],
    });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(track).toHaveValue("50");
    const before = await track.inputValue();

    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart", touchPoints: [{ x: box.x + 30, y }],
    });
    expect(await track.inputValue()).toBe(before);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ x: box.x + box.width / 3, y }],
    });
    await expect(track).not.toHaveValue(before);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await expect(track).toHaveValue(before);
    await expect(page.getByRole("button", { name: L.play, exact: true })).toBeVisible();

    const first = { x: box.x + 30, y, id: 1 };
    const second = { x: box.x + box.width * 0.75, y, id: 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first, second] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(track).toHaveValue(before);

    await page.locator("details.more > summary").tap();
    await page.setViewportSize({ width: 320, height: 460 });
    await track.scrollIntoViewIfNeeded();
    const viewportTrack = (await track.boundingBox())!;
    const scroll = () => page.locator(".app").evaluate(app => app.scrollTop + window.scrollY);
    const start = await scroll();
    const x = viewportTrack.x + viewportTrack.width / 2;
    const from = viewportTrack.y + viewportTrack.height * 0.8;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from }] });
    expect(await track.inputValue()).toBe(before);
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
