import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { signatureTicketOffset } from "../app/lib/export-signature.ts";
import { inspectPng } from "../app/lib/png.ts";
import { L, test, timeline } from "./browser.ts";

const fixture = (name: string) => resolve(import.meta.dirname, "../fixtures", name);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const picker = (page: Page) => page.locator('input[type="file"]');
const tone = (name: string, bytes: Buffer) => ({ name, mimeType: "audio/wav", buffer: bytes });
const webp = Buffer.from(
  "UklGRlYAAABXRUJQVlA4IEoAAACQAwCdASogABAAPp1AnEi8o6MhMAgDkBOJaACdMoR4GD6cU2lAAP7pD+MYryi1FfxZAX/4K5D/4GNRfHETI7BlzXqEPL64TgAAAA==",
  "base64",
);

async function dropImage(page: Page, png: Buffer, name: string, edit?: { left: number; height: number }): Promise<void> {
  await page.locator(".app").evaluate(async (app, { base64, name, edit }) => {
    let blob = new Blob([Uint8Array.from(atob(base64), byte => byte.charCodeAt(0))], { type: "image/png" });
    if (edit) {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width - edit.left;
      canvas.height = edit.height;
      canvas.getContext("2d")!.drawImage(bitmap, -edit.left, 0);
      bitmap.close();
      blob = await new Promise<Blob>((done, reject) => canvas.toBlob(
        next => next ? done(next) : reject(new Error("Canvas encoding failed")), "image/png",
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

test("cancels and retries Compact verification before refining audio", async ({ page, site }) => {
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
  const quality = page.locator("details.quality > summary");
  const verify = button(page, L.verify);
  const rebuild = button(page, L.rebuildPhase);

  await quality.click();
  await verify.click();
  await expect(button(page, L.cancel)).toBeVisible();
  await quality.click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "firstAudit")))
    .toEqual({ held: true, cancelled: true });
  await quality.click();
  await expect(page.locator(".quality .fold-body")).not.toHaveAttribute("inert", "");
  await verify.press("Enter");
  await expect(page.getByRole("table", { name: L.quality })).toBeVisible();
  const verified = button(page, L.selfCheck);
  await expect(verified).toBeVisible();
  await expect(verified).toBeDisabled();
  await expect(verified).toBeFocused();
  await rebuild.press("Enter");
  const refined = button(page, L.hintRefined);
  await expect(refined).toBeVisible();
  await expect(refined).toBeDisabled();
  await expect(refined).toBeFocused();
  await expect(button(page, L.saveAudio)).toBeEnabled();
});

test("round-trips phase-preserving PNG to the same 24-bit WAV", async ({ page, site }) => {
  await page.goto(site.url);
  await picker(page).setInputFiles(fixture("tone.wav"));
  await expect(page.locator(".facts")).toContainText(L.storeCompact);
  await page.getByRole("radio", { name: L.exact }).press("Space");
  await expect(page.locator(".facts")).toContainText(L.storeCompact);
  await button(page, L.discardChanges).click();
  await expect(page.getByRole("radio", { name: L.compact })).toBeChecked();
  await preservePhase(page);

  const png = await download(page, L.saveImage);
  expect(png.name).toMatch(/_M2\.png$/);
  expect(png.bytes[24]).toBe(16);
  expect(inspectPng(png.bytes)?.id).toMatch(/^[a-f0-9]{64}$/);
  const original = await download(page, L.saveAudio);
  await dropImage(page, png.bytes, png.name);
  await expect(page.getByRole("heading", { name: png.name })).toBeVisible();
  await expect(button(page, L.saveImage)).toBeHidden();
  await expect(button(page, L.rebuildPhase)).toBeDisabled();
  const audio = await download(page, L.saveAudio);
  expect(audio.name).toBe(png.name.replace(/\.png$/i, ".wav"));
  expect(audio.bytes.toString("ascii", 8, 12)).toBe("WAVE");
  expect(audio.bytes.readUInt16LE(34)).toBe(24);
  expect(audio.bytes.equals(original.bytes)).toBe(true);
  const samples = await page.evaluate(async body => {
    const bytes = Uint8Array.from(atob(body), character => character.charCodeAt(0));
    const rate = new DataView(bytes.buffer).getUint32(24, true);
    return (await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes.buffer)).length;
  }, audio.bytes.toString("base64"));
  expect(samples).toBe(audio.bytes.readUInt32LE(40) / 3);
});

test("branded Compact PNG preserves PCM on rename and recovers geometry after cropping", async ({ page, site }) => {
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

test("loads audio codecs and keeps the current project when a video has no audio track", async ({ page, site }) => {
  await page.goto(site.url);
  for (const name of ["speech-nb.amr", "alac.m4a", "tone-av.webm"]) {
    await picker(page).setInputFiles({ name, mimeType: "application/octet-stream", buffer: await readFile(fixture(name)) });
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(button(page, L.saveImage)).toBeEnabled();
  }

  const wav = await download(page, L.saveAudio);
  expect(wav.name).toBe("tone-av.wav");
  expect(wav.bytes.toString("ascii", 8, 12)).toBe("WAVE");
  expect(wav.bytes.readUInt32LE(24)).toBe(48000);
  expect(wav.bytes.readUInt32LE(40)).toBeGreaterThan(48000 * 3 * 0.8);

  await picker(page).setInputFiles(fixture("video-only.mp4"));
  await expect(page.getByRole("alert")).toHaveText(L.errNoAudioTrack);
  await expect(page.getByRole("heading", { name: "tone-av.webm", exact: true })).toBeVisible();
  await expect(button(page, L.saveImage)).toBeEnabled();
});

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
      [tagged.name, 53248, tagged],
      ["he-aac.m4a", 66150, fixture("he-aac.m4a")],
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

function holdReplacementDecode() {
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
        if (attempt !== 2) return await native;
        state.waiting = true;
        await Promise.all([
          native,
          new Promise<void>(done => {
            Reflect.set(window, "releaseDecode", done);
          }),
        ]);
        throw new Error("Deferred decode failure");
      } finally {
        if (attempt === 2) state.waiting = false;
        state.active--;
      }
    }
  };
}

function holdDemo() {
  const held = new WeakSet<Worker>();
  Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
    apply(post, worker: Worker, args) {
      if (args[0]?.kind === "demo") {
        held.add(worker);
        return;
      }
      Reflect.apply(post, worker, args);
    },
  });
  const terminate = Worker.prototype.terminate;
  Worker.prototype.terminate = function () {
    if (held.has(this)) Reflect.set(window, "demoTerminated", true);
    terminate.call(this);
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

test("cancels and supersedes imports without exposing stale exports", async ({ page, site }) => {
  await page.addInitScript(holdReplacementDecode);
  await page.addInitScript(holdDemo);
  await page.goto(site.url);
  const bytes = await readFile(fixture("tone.wav"));
  const open = (name: string) => picker(page).setInputFiles(tone(name, bytes));
  const save = button(page, L.saveImage);
  await button(page, L.demo).click();
  await expect(page.getByRole("progressbar", { name: L.stageDemo })).toBeVisible();
  await open("kept.wav");
  await expect(save).toBeEnabled();
  expect(await page.evaluate(() => Reflect.get(window, "demoTerminated"))).toBe(true);

  await open("cancelled.wav");
  await expect.poll(() => decodeStats(page)).toMatchObject({ waiting: true });
  await expect(save).toBeDisabled();
  await button(page, L.cancel).press("Enter");
  await expect(button(page, L.pickFile)).toBeFocused();
  expect((await download(page, L.saveImage)).name).toMatch(/^kept/);

  await open("superseded.wav");
  await open("latest.wav");
  await expect(save).toBeDisabled();
  await releaseDecode(page);

  await expect(page.getByRole("heading", { name: "latest.wav", exact: true })).toBeVisible();
  expect(await decodeStats(page)).toEqual({ started: 3, active: 0, peak: 1, waiting: false });
  expect((await download(page, L.saveImage)).name).toMatch(/^latest/);
  await expect(page.getByRole("alert")).toBeHidden();
});
