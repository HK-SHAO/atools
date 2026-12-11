import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { renderDemo } from "../app/lib/demo.ts";
import { inspectWave } from "../app/lib/wav.ts";
import { L, test } from "./browser.ts";

test.use({ basePath: "/tools/spectrum/" });

test("keeps a mounted PWA and its documents available offline across an update", async ({ site, page, context }) => {
  const base = new URL(site.url);
  const prefix = `atools:${new URL("sw.js", base).pathname}:`;
  const unrelated = ["atools:/sw.js:other", `${prefix}/sw.js:other`, "other-app"];
  const external = new Set<string>();
  const audioFiles = /\.(?:aac|flac|m4a|mp3|ogg|opus|wav)$/i;
  const audioRequests = new Set<string>();
  context.on("request", request => {
    const url = new URL(request.url());
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== base.origin) external.add(url.origin);
    if (request.resourceType() === "media" || audioFiles.test(url.pathname)) audioRequests.add(url.pathname);
  });

  await page.goto(new URL("cache-control.html", base).href);
  await page.evaluate(async names => { await Promise.all(names.map(name => caches.open(name))); }, [
    ...unrelated, `${prefix}stale`,
  ]);
  await page.goto(base.href);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const keys = await page.evaluate(() => caches.keys());
  expect(keys).toEqual(expect.arrayContaining(unrelated));
  expect(keys).not.toContain(`${prefix}stale`);
  const releaseKeys = () => page.evaluate(prefix => caches.keys().then(keys =>
    keys.filter(key => key.startsWith(prefix) && /^[0-9a-f]{24}$/.test(key.slice(prefix.length)))), prefix);
  const [current] = await releaseKeys();
  expect(current).toBeDefined();
  const assets = await page.evaluate(async key => (await (await caches.open(key)).keys()).map(request =>
    new URL(request.url).pathname), current!);
  expect(assets.filter(path => audioFiles.test(path))).toEqual([]);
  expect(assets).toContain(new URL("skills/spectrum-image/SKILL.md", base).pathname);
  expect(assets).not.toContain(new URL("skills/spectrum-image/assets/ode-to-joy.png", base).pathname);

  const skillURL = new URL("skills/spectrum/SKILL.md", base).href;
  const skillSource = await readFile(new URL("../app/public/skills/spectrum/SKILL.md", import.meta.url), "utf8");
  const skill = await page.request.get(skillURL);
  expect(skill.ok()).toBe(true);
  expect(skill.headers()["content-type"]).toContain("text/markdown");
  expect(await skill.text()).toBe(skillSource);
  await expect(page.locator('link[rel="help"]')).toHaveAttribute("href", /skills\/spectrum\/SKILL\.md$/);

  const manifest = await page.request.get(new URL("manifest.webmanifest", base).href);
  expect(manifest.headers()["content-type"]).toContain("manifest+json");
  const { scope, start_url } = await manifest.json();
  expect(new URL(scope, manifest.url()).href).toBe(base.href);
  expect(new URL(start_url, manifest.url()).href).toBe(base.href);

  const install = () => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const result = new Promise<ServiceWorkerState>(resolve => {
      registration.addEventListener("updatefound", () => {
        const candidate = registration.installing;
        candidate?.addEventListener("statechange", () => {
          if (candidate.state === "redundant" || candidate.state === "installed") resolve(candidate.state);
        });
      }, { once: true });
    });
    await registration.update();
    return result;
  });
  site.update("damaged");
  expect(await install()).toBe("redundant");
  await expect.poll(releaseKeys).toEqual([current]);
  site.update();
  expect(await install()).toBe("installed");
  await expect.poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.ready).waiting))).toBe(true);
  await page.reload();
  await expect(page.locator('meta[name="release"]')).toHaveCount(0);

  await site.stop();
  await context.setOffline(true);
  await page.close();
  const next = await context.newPage();
  await next.goto(new URL("index.html?source=offline", base).href);
  await expect(next).toHaveURL(`${base.href}?source=offline`);
  await expect(next.locator('meta[name="release"]')).toHaveAttribute("content", "next");
  expect(await next.evaluate(() => caches.keys())).not.toContain(current);

  const license = next.getByRole("contentinfo").getByRole("link", { name: "GPL-3.0-only", exact: true });
  const licenseURL = new URL("LICENSE", base).href;
  expect(await license.evaluate((link: HTMLAnchorElement) => link.href)).toBe(licenseURL);
  const [licenseText, thirdPartyText] = await next.evaluate(async urls => Promise.all(urls.map(async url =>
    (await fetch(url)).text())), [licenseURL, new URL("THIRD_PARTY_LICENSES.md", base).href]);
  expect(licenseText).toBe(await readFile(new URL("../LICENSE", import.meta.url), "utf8"));
  expect(thirdPartyText).toContain("# Third-party licenses");

  await next.getByRole("button", { name: L.demo }).click();
  await expect(next.getByRole("heading", { name: L.demoTitle, exact: true })).toBeVisible();
  await expect(next.getByRole("button", { name: L.saveImage })).toBeEnabled();
  await next.locator("details.quality > summary").click();
  await expect(next.getByRole("button", { name: L.sourceAudio, exact: true })).toBeDisabled();
  await expect(next.getByRole("button", { name: L.verify, exact: true })).toBeEnabled();
  const wavDownload = next.waitForEvent("download");
  await next.getByRole("button", { name: L.saveAudio }).click();
  const bytes = await readFile(await (await wavDownload).path());
  const { sr, pcm } = renderDemo();
  const wave = inspectWave(bytes);
  expect(wave).toMatchObject({ rate: sr, channels: 1, frames: pcm.length, dataSize: pcm.length * 3 });
  const { dataStart } = wave!;
  let maxError = 0;
  for (let i = 0; i < pcm.length; i++) {
    const sample = bytes.readIntLE(dataStart + i * 3, 3);
    maxError = Math.max(maxError, Math.abs(sample - Math.round(pcm[i]! * 0x800000)));
  }
  expect(maxError).toBeLessThanOrEqual(1);

  const popup = next.waitForEvent("popup");
  await next.getByRole("banner").getByRole("link", { name: L.agentSkill, exact: true }).click();
  const skillPage = await popup;
  await expect(skillPage).toHaveURL(skillURL);
  await expect(skillPage.locator("body")).toContainText(skillSource.trimEnd());
  expect([...external]).toEqual([]);
  expect([...audioRequests]).toEqual([]);
});
