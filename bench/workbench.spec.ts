import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { signatureTicketOffset } from "../app/lib/export-signature.ts";
import { inspectPng } from "../app/lib/png.ts";
import { wavFile } from "../app/lib/wav.ts";
import { L, openDemo, test, timeline } from "./browser.ts";

const fixture = (name: string) => resolve(import.meta.dirname, "../fixtures", name);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const picker = (page: Page) => page.locator('input[type="file"]');
const tone = (name: string, bytes: Buffer) => ({ name, mimeType: "audio/wav", buffer: bytes });
const webp = Buffer.from(
  "UklGRlYAAABXRUJQVlA4IEoAAACQAwCdASogABAAPp1AnEi8o6MhMAgDkBOJaACdMoR4GD6cU2lAAP7pD+MYryi1FfxZAX/4K5D/4GNRfHETI7BlzXqEPL64TgAAAA==",
  "base64",
);

async function dropImage(page: Page, png: Buffer, name: string, edit?: "jpeg" | { left: number; height: number }): Promise<void> {
  await page.locator(".app").evaluate(async (app, { base64, name, edit }) => {
    let blob = new Blob([Uint8Array.from(atob(base64), byte => byte.charCodeAt(0))], { type: "image/png" });
    if (edit) {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      const lossy = edit === "jpeg";
      canvas.width = lossy ? Math.round(bitmap.width * 0.7) : bitmap.width - edit.left;
      canvas.height = lossy ? Math.round(bitmap.height * 0.7) : edit.height;
      const ctx = canvas.getContext("2d")!;
      if (lossy) ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      else ctx.drawImage(bitmap, -edit.left, 0);
      bitmap.close();
      blob = await new Promise<Blob>((done, reject) => canvas.toBlob(
        next => next ? done(next) : reject(new Error("Canvas encoding failed")), lossy ? "image/jpeg" : "image/png", 0.08,
      ));
    }
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([blob], name, { type: blob.type }));
    app.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  }, { base64: png.toString("base64"), name, edit });
}

async function download(page: Page, name: string) {
  const ready = page.waitForEvent("download");
  await button(page, name).click();
  const file = await ready;
  return { bytes: await readFile(await file.path()), name: file.suggestedFilename() };
}

async function preservePhase(page: Page) {
  await page.getByRole("radio", { name: L.exact }).press("Space");
  await button(page, L.apply).click();
  await expect(page.locator(".facts")).toContainText(L.storeExact);
}

test("verifies Compact and Exact output and rebuilds phase", async ({ page, site }) => {
  await page.addInitScript(() => {
    const audit = { held: false, cancelled: false };
    const paused = new WeakSet<Worker>();
    Reflect.set(window, "firstAudit", audit);
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(post, worker: Worker, args) {
        if (!audit.held && args[0]?.kind === "audit") {
          audit.held = true;
          paused.add(worker);
          return;
        }
        Reflect.apply(post, worker, args);
      },
    });
    const terminate = Worker.prototype.terminate;
    Worker.prototype.terminate = function () {
      if (paused.has(this)) audit.cancelled = true;
      terminate.call(this);
    };
  });
  await page.goto(site.url);
  await picker(page).setInputFiles(fixture("tone.wav"));
  await expect(timeline(page)).toBeVisible();
  const facts = page.locator(".facts");
  const quality = page.locator("details.quality > summary");
  const verify = button(page, L.verify);
  const rebuild = button(page, L.rebuildPhase);

  await expect(facts).toContainText(L.storeCompact);
  await quality.click();
  await verify.click();
  await expect(button(page, L.cancel)).toBeVisible();
  await quality.click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "firstAudit")))
    .toEqual({ held: true, cancelled: true });
  await quality.click();
  await expect(page.locator(".quality .fold-body")).not.toHaveAttribute("inert", "");
  await verify.press("Enter");
  await expect(page.getByText(L.lossLsd, { exact: true })).toBeVisible();
  await expect(page.getByText(L.caseLossy, { exact: true })).toBeVisible();
  await expect(page.getByText(L.caseHalf, { exact: true })).toBeVisible();
  const verified = button(page, L.selfCheck);
  await expect(verified).toBeVisible();
  await expect(verified).toBeDisabled();
  await expect(verified).toBeFocused();
  await rebuild.press("Enter");
  const refined = button(page, L.hintRefined);
  await expect(refined).toBeVisible();
  await expect(refined).toBeDisabled();
  await expect(refined).toBeFocused();
  await expect(page.getByText(L.hintRefined, { exact: true })).toHaveCount(1);
  await expect(button(page, L.saveAudio)).toBeEnabled();

  await preservePhase(page);
  await expect(rebuild).toBeVisible();
  await expect(rebuild).toBeDisabled();
  await verify.click();
  await expect(verified).toBeDisabled();
});

test("downloads Exact PNG and WAV and converts PNG, JPEG, and WebP", async ({ page, site }) => {
  const errors: string[] = [];
  page.on("pageerror", err => errors.push(err.message));
  await openDemo(page, site.url);
  await preservePhase(page);

  const png = await download(page, L.saveImage);
  expect(png.name).toMatch(/_M2\.png$/);
  expect([...png.bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(png.bytes[24]).toBe(16);
  expect(inspectPng(png.bytes)?.id).toMatch(/^[a-f0-9]{64}$/);
  const original = await download(page, L.saveAudio);
  await dropImage(page, png.bytes, png.name);
  await expect(page.getByRole("heading", { name: png.name })).toBeVisible();
  await expect(button(page, L.saveImage)).toBeHidden();
  await expect(button(page, L.verify)).toBeHidden();
  await expect(button(page, L.rebuildPhase)).toBeDisabled();
  await expect(page.getByRole("radio", { name: L.exact })).toBeHidden();
  const audio = await download(page, L.saveAudio);
  expect(audio.name).toBe(png.name.replace(/\.png$/i, ".wav"));
  expect(audio.bytes.toString("ascii", 0, 4)).toBe("RIFF");
  expect(audio.bytes.toString("ascii", 8, 12)).toBe("WAVE");
  expect(audio.bytes.readUInt16LE(34)).toBe(24);
  expect(audio.bytes.equals(original.bytes)).toBe(true);
  const samples = await page.evaluate(async body => {
    const bytes = Uint8Array.from(atob(body), character => character.charCodeAt(0));
    const rate = new DataView(bytes.buffer).getUint32(24, true);
    return (await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes.buffer)).length;
  }, audio.bytes.toString("base64"));
  expect(samples).toBe(audio.bytes.readUInt32LE(40) / 3);

  const jpeg = png.name.replace(/\.png$/, ".jpg");
  await dropImage(page, png.bytes, jpeg, "jpeg");
  await expect(page.getByText(jpeg, { exact: true })).toBeVisible();
  await expect(button(page, L.saveAudio)).toBeEnabled();
  const restored = await download(page, L.saveAudio);
  expect(restored.bytes.readUInt32LE(24)).toBe(audio.bytes.readUInt32LE(24));
  expect(restored.bytes.readUInt32LE(40)).toBe(audio.bytes.readUInt32LE(40));

  await picker(page).setInputFiles({ name: "gradient.webp", mimeType: "image/webp", buffer: webp });
  await expect(page.getByRole("heading", { name: "gradient.webp" })).toBeVisible();
  await expect(button(page, L.rebuildPhase)).toBeVisible();
  await expect(page.locator("details.quality")).toBeHidden();
  const gradient = await download(page, L.saveAudio);
  expect(gradient.name).toBe("gradient.wav");
  expect(gradient.bytes.toString("ascii", 8, 12)).toBe("WAVE");
  expect(errors).toEqual([]);
});

test("branded Compact PNG preserves PCM on rename and recovers geometry after edits", async ({ page, site }) => {
  await page.goto(site.url);
  await picker(page).setInputFiles(fixture("tone.wav"));
  await expect(timeline(page)).toBeVisible();
  const png = await download(page, L.saveImage);
  expect(png.name).toMatch(/_M2\.png$/);
  const info = inspectPng(png.bytes);
  expect(info?.id).toMatch(/^[a-f0-9]{64}$/);
  expect(info?.colorType).toBe(3);
  expect(info?.width).toBeGreaterThanOrEqual(320);

  const before = await download(page, L.saveAudio);
  await dropImage(page, png.bytes, "renamed.png");
  await expect(page.getByRole("heading", { name: "renamed.png" })).toBeVisible();
  const after = await download(page, L.saveAudio);
  expect(after.bytes.equals(before.bytes)).toBe(true);

  const jpeg = png.name.replace(/\.png$/, ".jpg");
  await dropImage(page, png.bytes, jpeg, "jpeg");
  await expect(page.getByRole("heading", { name: jpeg })).toBeVisible();
  const resized = await download(page, L.saveAudio);
  expect(resized.bytes.readUInt32LE(24)).toBe(before.bytes.readUInt32LE(24));
  expect(resized.bytes.readUInt32LE(40)).toBe(before.bytes.readUInt32LE(40));

  const [, rate, , hop, frames, bins] = JSON.parse(info!.meta!) as number[];
  await dropImage(page, png.bytes, "cropped.png", {
    left: Math.floor(info!.width / 2),
    height: bins! + signatureTicketOffset(info!.width) + 8,
  });
  await expect(page.getByRole("heading", { name: "cropped.png" })).toBeVisible();
  const cropped = await download(page, L.saveAudio);
  expect(cropped.bytes.readUInt32LE(24)).toBe(rate);
  expect(cropped.bytes.readUInt32LE(40) / 3).toBe(frames! * hop!);
});

test("advanced settings animate in both directions and exclude closed controls from focus", async ({ page, site }) => {
  await openDemo(page, site.url);
  const details = page.locator("details.more");
  const summary = details.locator("summary");
  const rate = page.getByRole("combobox", { name: L.sampleRate });
  await expect(rate).toBeHidden();
  const geometry = await details.evaluate(async (el: HTMLDetailsElement) => {
    el.style.setProperty("--motion-panel", "400ms");
    const height = () => el.getBoundingClientRect().height;
    const sample = async (milliseconds: number) => {
      const end = performance.now() + milliseconds;
      const values: number[] = [];
      do {
        await new Promise<void>(done => requestAnimationFrame(() => done()));
        values.push(height());
      } while (performance.now() < end);
      return values;
    };
    const settledHeight = async () => {
      height();
      await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished));
      return height();
    };

    const closed = height();
    el.open = true;
    const opening = await sample(440);
    const open = await settledHeight();
    el.open = false;
    const closing = await sample(150);
    const beforeReverse = height();
    el.open = true;
    const afterReverse = height();
    return { closed, opening, open, closing, beforeReverse, afterReverse, reopened: await settledHeight() };
  });
  const midway = (height: number) => height > geometry.closed + 10 && height < geometry.open - 10;
  expect(geometry.opening.some(midway)).toBe(true);
  expect(geometry.closing.some(midway)).toBe(true);
  expect(midway(geometry.beforeReverse)).toBe(true);
  expect(Math.abs(geometry.afterReverse - geometry.beforeReverse) / (geometry.open - geometry.closed)).toBeLessThan(0.04);
  expect(geometry.reopened).toBeCloseTo(geometry.open, 0);

  const fields = details.locator(".compact-fields");
  const depth = page.getByRole("combobox", { name: L.depth });
  await expect(depth).toBeVisible();
  const height = await fields.evaluate(el => el.getBoundingClientRect().height);
  await page.getByRole("radio", { name: L.exact }).press("Space");
  await expect(fields).toHaveAttribute("inert", "");
  await expect.poll(async () => {
    const current = await fields.evaluate(el => el.getBoundingClientRect().height);
    return current > 4 && current < height - 4;
  }).toBe(true);
  await expect(depth).toBeHidden();
  await expect.poll(() => fields.evaluate(el => el.getBoundingClientRect().height)).toBe(0);

  await summary.press("Space");
  await expect(rate).toBeHidden();
  await expect(details.locator(".fold-body")).toHaveAttribute("inert", "");
  await expect(summary).toBeFocused();
});

test("reduced motion opens settings instantly and an invalid trim restores focus", async ({ page, site }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openDemo(page, site.url);
  const details = page.locator("details.more");
  const summary = details.locator("summary");
  const input = page.getByRole("spinbutton", { name: L.rangeFromAria });
  await summary.press("Space");
  await expect(input).toBeVisible();
  const timing = await details.evaluate(el => getComputedStyle(el, "::details-content").transitionDuration);
  expect(timing.split(", ").every(value => value === "0s")).toBe(true);
  await page.getByRole("radio", { name: L.exact }).press("Space");
  const fields = details.locator(".compact-fields");
  expect(await fields.evaluate(el => el.getBoundingClientRect().height)).toBe(0);
  await expect(fields).toHaveAttribute("inert", "");
  await input.fill("9999");
  await summary.press("Space");
  await expect(input).toBeHidden();

  await button(page, L.apply).click();
  await expect(page.getByText(L.errRange, { exact: true })).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill("0");
  await expect(page.getByText(L.errRange, { exact: true })).toBeHidden();
});

test("reuses the PNG download URL without invalidating an activated download on clear", async ({ page, site }) => {
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    let images = 0;
    Reflect.set(window, "pngUrls", () => images);
    URL.createObjectURL = value => {
      if (value instanceof Blob && value.type === "image/png") images++;
      return create(value);
    };
  });
  await page.goto(site.url);
  await picker(page).setInputFiles(fixture("tone.wav"));
  await expect(timeline(page)).toBeVisible();
  const first = await download(page, L.saveImage);
  const ready = page.waitForEvent("download");
  await button(page, L.saveImage).click();
  await button(page, L.clear).click();
  const second = await ready;
  expect(await readFile(await second.path())).toEqual(first.bytes);
  expect(await page.evaluate(() => (Reflect.get(window, "pngUrls") as () => number)())).toBe(1);
});

test("cancels a pending WAV save and retries with one click", async ({ page, site }) => {
  const names: string[] = [];
  page.on("download", file => names.push(file.suggestedFilename()));
  await page.addInitScript(() => {
    let held = false;
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(post, worker, args) {
        if (!held && args[0]?.kind === "synthesise") {
          held = true;
          return;
        }
        Reflect.apply(post, worker, args);
      },
    });
  });
  await page.goto(site.url);
  await picker(page).setInputFiles(fixture("tone.wav"));
  const save = button(page, L.saveAudio);
  await save.click();
  await expect(save).toBeDisabled();
  await button(page, L.cancel).click();
  await expect(save).toBeEnabled();
  const wav = await download(page, L.saveAudio);
  expect(wav.name).toBe("tone.wav");
  expect(wav.bytes.toString("ascii", 8, 12)).toBe("WAVE");
  expect(names).toEqual(["tone.wav"]);
});

test("abandons WAV packing on page hide and can download the same audio after return", async ({ page, site }) => {
  const samples = 290_001;
  const file = await wavFile(new Float32Array(samples).fill(0.1), 48_000);
  const names: string[] = [];
  page.on("download", next => names.push(next.suggestedFilename()));
  await page.goto(site.url);
  await picker(page).setInputFiles(tone("long.wav", Buffer.from(await file.arrayBuffer())));
  await expect(timeline(page)).toBeVisible();
  await page.evaluate(() => {
    const Channel = window.MessageChannel;
    const held = { message: false, closed: 0 };
    Reflect.set(window, "heldWave", held);
    window.MessageChannel = class extends Channel {
      constructor() {
        super();
        if (held.message) return;
        this.port1.postMessage = () => { held.message = true; };
        for (const port of [this.port1, this.port2]) {
          const close = port.close.bind(port);
          port.close = () => {
            held.closed++;
            close();
          };
        }
      }
    };
  });

  const save = button(page, L.saveAudio);
  await save.click();
  await expect(button(page, L.savingWav)).toBeDisabled();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "heldWave")))
    .toMatchObject({ message: true, closed: 0 });
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(save).toBeEnabled();
  expect(await page.evaluate(() => Reflect.get(window, "heldWave"))).toEqual({ message: true, closed: 2 });

  const wav = await download(page, L.saveAudio);
  expect(wav.name).toBe("long.wav");
  expect(wav.bytes.toString("ascii", 8, 12)).toBe("WAVE");
  expect(wav.bytes.readUInt32LE(40)).toBe(samples * 3);
  expect(wav.bytes.length).toBe(44 + samples * 3 + 1);
  expect(names).toEqual(["long.wav"]);
});

test("keeps keyboard focus and preserves the current work when a replacement fails", async ({ page, site }) => {
  await page.goto(site.url);
  await expect(page.getByRole("main")).toHaveCount(1);
  const about = button(page, L.about);
  const dialog = page.getByRole("dialog");
  await about.press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(about).toBeFocused();

  const open = button(page, L.pickFile);
  const first = page.waitForEvent("filechooser");
  await open.press("Enter");
  await (await first).setFiles(fixture("tone.wav"));
  await expect(page.getByText("tone.wav", { exact: true })).toBeVisible();
  await expect(open).toBeFocused();

  const replacement = page.waitForEvent("filechooser");
  await open.press("Enter");
  await (await replacement).setFiles({
    name: "unreadable.wav", mimeType: "audio/wav", buffer: Buffer.from("Not a wave file"),
  });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByText("tone.wav", { exact: true })).toBeVisible();
  await expect(open).toBeFocused();
  expect((await download(page, L.saveImage)).name).toMatch(/^tone/);

  await button(page, L.clear).press("Enter");
  await expect(timeline(page)).toBeHidden();
  await expect(open).toBeFocused();
});

test("applies a settings draft explicitly and can discard it", async ({ page, site }) => {
  await openDemo(page, site.url);
  const facts = page.locator(".facts");
  const exact = page.getByRole("radio", { name: L.exact });
  const apply = button(page, L.apply);
  const undo = button(page, L.discardChanges);
  await expect(facts).toContainText(L.storeCompact);
  await expect(apply).toBeVisible();
  await expect(undo).toBeVisible();
  await expect(apply).toBeDisabled();
  await expect(undo).toBeDisabled();
  await page.locator("details.more > summary").click();
  const sampleRate = page.getByRole("combobox", { name: L.sampleRate, exact: true });
  await sampleRate.selectOption("8000");
  await exact.press("Space");
  await expect(facts).toContainText(L.storeCompact);
  await expect(apply).toBeEnabled();

  const start = page.getByRole("spinbutton", { name: L.rangeFromAria });
  const end = page.getByRole("spinbutton", { name: L.rangeToAria });
  await start.fill("3");
  await end.fill("1");
  await apply.click();
  await expect(start).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toHaveText(L.errRange);
  await expect(facts).toContainText(L.storeCompact);

  await start.fill("0");
  await end.fill("9999");
  await apply.click();
  await expect(end).toHaveAttribute("aria-invalid", "true");
  await expect(end).toBeFocused();
  await expect(start).not.toHaveAttribute("aria-invalid", "true");

  await undo.click();
  await expect(page.getByRole("radio", { name: L.compact })).toBeChecked();
  await expect(sampleRate).toHaveValue("0");
  await expect(page.getByRole("alert")).toBeHidden();
  await expect(undo).toBeVisible();
  await expect(undo).toBeDisabled();
  await preservePhase(page);
});

test("loads AMR through the Wasm decoder under the deployment policy", async ({ page, site }) => {
  await page.goto(site.url);
  await picker(page).setInputFiles(fixture("speech-nb.amr"));
  await expect(timeline(page)).toBeVisible();
  await expect(page.getByRole("button", { name: L.saveImage })).toBeEnabled();
});

test("offers audio and video container extensions in the file picker", async ({ page, site }) => {
  await page.goto(site.url);
  const accepted = (await picker(page).getAttribute("accept"))?.split(",");
  expect(accepted).toEqual(expect.arrayContaining(["audio/*", ".m4a", ".m4b", ".m4v", ".mp4", ".mov", ".webm", ".mkv"]));
});

for (const [name, rate, exactSamples] of [
  ["tone.aac"], ["aac-lc.m4a", 44100, 66150], ["he-aac.m4a", 44100, 66150], ["alac.m4a", 44100, 66150],
  ["tone-av.mp4", 44100, 44100], ["tone-av.mov", 44100, 44100], ["tone-av.webm", 48000], ["tone-av.mkv", 44100],
] as const) {
  test(`imports and exports the audio in ${name}`, async ({ page, site }) => {
    await page.goto(site.url);
    await picker(page).setInputFiles({ name, mimeType: "application/octet-stream", buffer: await readFile(fixture(name)) });
    await expect(timeline(page)).toBeVisible();
    await expect(button(page, L.saveImage)).toBeEnabled();
    const wav = await download(page, L.saveAudio);
    expect(wav.name).toBe(name.replace(/\.[^.]+$/, ".wav"));
    expect(wav.bytes.toString("ascii", 8, 12)).toBe("WAVE");
    const sr = wav.bytes.readUInt32LE(24);
    const samples = wav.bytes.readUInt32LE(40) / 3;
    if (rate) expect(sr).toBe(rate);
    if (exactSamples) expect(samples).toBe(exactSamples);
    expect(samples / sr).toBeGreaterThan(0.8);
    expect(samples / sr).toBeLessThan(2);
    let peak = 0;
    for (let i = 0; i < samples; i++) peak = Math.max(peak, Math.abs(wav.bytes.readIntLE(44 + 3 * i, 3)));
    expect(peak).toBeGreaterThan(0x10000);
  });
}

test.describe("with browser audio decoding unavailable", () => {
  test.use({ serviceWorkers: "block" });

  test("imports ADTS, M4A and MP4 AAC via the software decoder", async ({ context, page, site }) => {
    let intercepted = false;
    await context.route(/\/assets\/pipeline\.worker-[^/]+\.js$/, async route => {
      const response = await route.fetch();
      const body = `globalThis.AudioDecoder = undefined;\n${await response.text()}`;
      await route.fulfill({ response, body });
      intercepted = true;
    });
    await page.addInitScript(() => { Reflect.set(window, "OfflineAudioContext", undefined); });
    await page.goto(site.url);
    const tag = Buffer.alloc(138);
    tag.write("ID3");
    tag[3] = 4;
    tag[8] = 1;
    const tagged = {
      name: "tagged.aac", mimeType: "application/octet-stream",
      buffer: Buffer.concat([tag, await readFile(fixture("tone.aac"))]),
    };
    for (const [name, samples, input] of [
      ["tone.aac", 53248, fixture("tone.aac")], [tagged.name, 53248, tagged],
      ["aac-lc.m4a", 66150, fixture("aac-lc.m4a")], ["he-aac.m4a", 66150, fixture("he-aac.m4a")],
      ["tone-av.mp4", 44100, fixture("tone-av.mp4")],
    ] as const) {
      await picker(page).setInputFiles(input);
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
      const wav = await download(page, L.saveAudio);
      expect(wav.bytes.readUInt32LE(24)).toBe(44100);
      expect(wav.bytes.readUInt32LE(40) / 3).toBe(samples);
    }
    expect(intercepted).toBe(true);
  });
});

test("explains a video with no audio track and keeps the current project", async ({ page, site }) => {
  await openDemo(page, site.url);
  const project = page.locator("#current-file");
  const original = await project.textContent();
  await picker(page).setInputFiles(fixture("video-only.mp4"));
  await expect(page.getByRole("alert")).toHaveText(L.errNoAudioTrack);
  await expect(project).toHaveText(original!);
  await expect(button(page, L.saveImage)).toBeEnabled();
});

test("ignores a late demo fetch after cancellation and file replacement", async ({ page, site }) => {
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = async (input, options) => {
      if (typeof input !== "string" || !input.endsWith(".ogg")) return fetch(input, options);
      const response = await fetch(input);
      await new Promise<void>(done => {
        Reflect.set(window, "releaseDemo", done);
      });
      return response;
    };
  });
  await page.goto(site.url);
  const demo = page.getByRole("button", { name: L.demo });
  await demo.click();
  await page.waitForFunction(() => typeof Reflect.get(window, "releaseDemo") === "function");
  await button(page, L.cancel).click();
  await expect(demo).toBeVisible();
  await picker(page).setInputFiles(fixture("tone.wav"));
  await expect(timeline(page)).toBeVisible();
  await page.evaluate(() => {
    const done = Reflect.get(window, "releaseDemo") as () => void;
    done();
  });
  const png = await download(page, L.saveImage);
  expect(png.name).toMatch(/^tone/);
});

function watchNativeDecode({ holdAt, reject }: { holdAt: number; reject: boolean }) {
  const state = { started: 0, active: 0, peak: 0, waiting: false };
  Reflect.set(window, "decodeStats", state);
  const Context = window.OfflineAudioContext;
  window.OfflineAudioContext = class extends Context {
    override async decodeAudioData(data: ArrayBuffer): Promise<AudioBuffer> {
      const native = super.decodeAudioData(data);
      const attempt = ++state.started;
      state.active++;
      state.peak = Math.max(state.peak, state.active);
      try {
        if (attempt !== holdAt) return await native;
        state.waiting = true;
        const [buffer] = await Promise.all([
          native,
          new Promise<void>(done => {
            Reflect.set(window, "releaseDecode", done);
          }),
        ]);
        if (reject) throw new Error("Deferred decode failure");
        return buffer;
      } finally {
        if (attempt === holdAt) state.waiting = false;
        state.active--;
      }
    }
  };
}

const decodeStats = (page: Page) => page.evaluate(() => Reflect.get(window, "decodeStats") as {
  started: number;
  active: number;
  peak: number;
  waiting: boolean;
});

const releaseDecode = (page: Page) => page.evaluate(() => {
  const release = Reflect.get(window, "releaseDecode") as () => void;
  release();
});

test("serializes native decode and skips superseded replacements", async ({ page, site }) => {
  await page.addInitScript(watchNativeDecode, { holdAt: 1, reject: false });
  await page.goto(site.url);
  const bytes = await readFile(fixture("tone.wav"));
  await picker(page).setInputFiles(tone("first.wav", bytes));
  await expect.poll(() => decodeStats(page)).toMatchObject({ started: 1, waiting: true });
  await picker(page).setInputFiles(tone("superseded.wav", bytes));
  await picker(page).setInputFiles(tone("latest.wav", bytes));
  await releaseDecode(page);
  await expect(page.getByText("latest.wav", { exact: true })).toBeVisible();
  expect(await decodeStats(page)).toEqual({ started: 2, active: 0, peak: 1, waiting: false });
  expect((await download(page, L.saveImage)).name).toMatch(/^latest/);
});

test("opens an image while a superseded audio decoder is still finishing", async ({ page, site }) => {
  await page.addInitScript(watchNativeDecode, { holdAt: 1, reject: false });
  await page.goto(site.url);
  await picker(page).setInputFiles(fixture("tone.wav"));
  await expect.poll(() => decodeStats(page)).toMatchObject({ waiting: true });

  await picker(page).setInputFiles({ name: "latest.webp", mimeType: "image/webp", buffer: webp });
  const current = page.getByRole("heading", { name: "latest.webp" });
  await expect(current).toBeVisible();
  expect(await decodeStats(page)).toMatchObject({ active: 1, waiting: true });

  await releaseDecode(page);
  await expect.poll(() => decodeStats(page)).toMatchObject({ active: 0, waiting: false });
  await expect(current).toBeVisible();
  await expect(page.getByRole("alert")).toBeHidden();
});

test("plays image audio below Web Audio's guaranteed buffer sample rates at its original speed", async ({ page, site }) => {
  await page.addInitScript(() => {
    const Context = window.AudioContext;
    window.AudioContext = class extends Context {
      override createBuffer(channels: number, length: number, rate: number) {
        if (rate < 8000) throw new RangeError("Unsupported buffer sample rate");
        return super.createBuffer(channels, length, rate);
      }

      override createBufferSource() {
        const node = super.createBufferSource();
        const start = node.start.bind(node);
        node.start = (when, offset, duration) => {
          Reflect.set(window, "importedAudio", { rate: node.buffer?.sampleRate, speed: node.playbackRate.value, offset });
          start(when, offset, duration);
        };
        return node;
      }
    };
  });
  await page.goto(site.url);
  await picker(page).setInputFiles({
    name: "gradient_SR1000_N256_H64_F32_L2048_B8.webp",
    mimeType: "image/webp", buffer: webp,
  });
  const track = timeline(page);
  await expect(track).toBeVisible();
  await page.locator(".spec").click();
  await button(page, L.play).click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "importedAudio"))).toMatchObject({
    rate: 8000, speed: 0.125,
  });
  const offset: number = await page.evaluate(() => Reflect.get(window, "importedAudio").offset);
  expect(offset).toBeCloseTo(0.128, 3);
  await expect(button(page, L.play)).toBeVisible();
  await expect(page.getByRole("alert")).toBeHidden();
});

test("cancels replacement without exposing stale exports or late decode errors", async ({ page, site }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(watchNativeDecode, { holdAt: 2, reject: true });
  await page.goto(site.url);
  const bytes = await readFile(fixture("tone.wav"));
  await picker(page).setInputFiles(tone("kept.wav", bytes));
  await expect(page.getByText("kept.wav", { exact: true })).toBeVisible();
  await expect(button(page, L.saveImage)).toBeEnabled();

  await picker(page).setInputFiles(tone("cancelled.wav", bytes));
  await expect.poll(() => decodeStats(page)).toMatchObject({ waiting: true });
  await expect(button(page, L.saveImage)).toBeDisabled();
  await button(page, L.cancel).press("Enter");
  await expect(button(page, L.pickFile)).toBeFocused();
  await expect(button(page, L.saveImage)).toBeEnabled();
  await releaseDecode(page);
  await expect.poll(() => decodeStats(page)).toMatchObject({ active: 0, waiting: false });

  expect((await download(page, L.saveImage)).name).toMatch(/^kept/);
  await expect(page.getByRole("alert")).toBeHidden();
  expect(errors).toEqual([]);
});
