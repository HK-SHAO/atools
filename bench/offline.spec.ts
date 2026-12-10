import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { L, openDemo, test } from "./browser.ts";

for (const mount of ["/", "/tools/spectrum/"]) {
  test.describe(`PWA at ${mount}`, () => {
    test.use({ basePath: mount });

    test("installs, keeps caches isolated, and converts again offline", async ({ site, page, context }) => {
      const origin = new URL(site.url).origin;
      const external = new Set<string>();
      context.on("request", request => {
        const url = new URL(request.url());
        if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== origin) external.add(url.origin);
      });
      const prefix = `atools:${mount}sw.js:`;
      const unrelated = mount === "/" ? "atools:/tools/spectrum/sw.js:other" : "atools:/sw.js:other";
      await page.goto(new URL("cache-control.html", site.url).href);
      await page.evaluate(async ({ prefix, unrelated }) => {
        await Promise.all([caches.open(`${prefix}stale`), caches.open(unrelated), caches.open("other-app")]);
      }, { prefix, unrelated });
      await page.goto(site.url);
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
      await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(expect.arrayContaining([unrelated, "other-app"]));
      expect(await page.evaluate(() => caches.keys())).not.toContain(`${prefix}stale`);

      const skillURL = new URL("skills/spectrum/SKILL.md", site.url).href;
      const skillSource = await readFile(new URL("../app/public/skills/spectrum/SKILL.md", import.meta.url), "utf8");
      const skillResponse = await page.request.get(skillURL);
      expect(skillResponse.ok()).toBe(true);
      expect(skillResponse.headers()["content-type"]).toContain("text/markdown");
      expect(await skillResponse.text()).toBe(skillSource);
      expect(await page.locator('link[rel="help"]').evaluate((link: HTMLLinkElement) => link.href)).toBe(skillURL);
      await expect(page.getByRole("link", { name: L.agentSkill, exact: true })).toBeVisible();

      const manifest = await page.locator('link[rel="manifest"]').evaluate(async (link: HTMLLinkElement) => {
        const response = await fetch(link.href);
        const data = await response.json() as { scope: string; start_url: string; display: string; icons: { src: string }[] };
        return {
          type: response.headers.get("content-type"),
          scope: new URL(data.scope, link.href).pathname,
          start: new URL(data.start_url, link.href).pathname,
          display: data.display,
          icons: await Promise.all(data.icons.map(async icon => (await fetch(new URL(icon.src, link.href))).ok)),
        };
      });
      expect(manifest).toMatchObject({ type: expect.stringContaining("manifest+json"), scope: mount, start: mount, display: "standalone", icons: [true, true] });
      const assets = () => page.evaluate(async prefix => {
        const key = (await caches.keys()).find(name => name.startsWith(prefix));
        if (!key) return [];
        return (await (await caches.open(key)).keys()).map(request => new URL(request.url).pathname);
      }, prefix);
      expect(await assets()).toEqual(expect.arrayContaining([
        mount, expect.stringMatching(/\.wasm$/), expect.stringMatching(/\.css$/),
        expect.stringMatching(/\.webmanifest$/), expect.stringMatching(/\.js$/),
      ]));
      expect(await assets()).not.toContain(`${mount}sw.js`);
      expect(await page.evaluate(async () => {
        const response = await fetch("./missing-chunk.js");
        return response.ok && response.headers.get("content-type")?.startsWith("text/html");
      })).toBe(true);
      expect(await assets()).not.toContain(`${mount}missing-chunk.js`);

      await expect.poll(assets).toContainEqual(expect.stringMatching(/\.ogg$/));

      site.failNavigation(503);
      await page.reload();
      await expect(page.getByRole("button", { name: L.demo })).toBeVisible();
      site.failNavigation(404);
      expect((await page.reload())?.status()).toBe(404);
      site.failNavigation(0);
      await page.reload();
      await page.goto(new URL("index.html", site.url).href);
      await expect(page).toHaveURL(site.url);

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
      const current = (await page.evaluate(() => caches.keys())).find(key => key.startsWith(prefix));
      expect(current).toBeDefined();
      site.update("damaged");
      expect(await install()).toBe("redundant");
      await expect.poll(async () =>
        (await page.evaluate(() => caches.keys())).filter(key => key.startsWith(prefix)),
      ).toEqual([current]);
      site.update();
      expect(await install()).toBe("installed");
      await expect.poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.ready).waiting))).toBe(true);
      await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
      await page.reload();
      await expect(page.locator('meta[name="release"]')).toHaveCount(0);

      await site.stop();
      await context.setOffline(true);
      expect(await page.evaluate(() => fetch("./missing-chunk.js", { cache: "reload" }).then(() => true, () => false))).toBe(false);
      await openDemo(page, site.url);
      await expect(page.getByRole("button", { name: L.saveImage })).toBeEnabled();
      await page.close();
      const next = await context.newPage();
      await openDemo(next, site.url);
      await expect(next.locator('meta[name="release"]')).toHaveAttribute("content", "next");
      expect(await next.evaluate(() => caches.keys())).not.toContain(current);

      const skillPopup = next.waitForEvent("popup");
      await next.getByRole("link", { name: L.agentSkill, exact: true }).click();
      const skillPage = await skillPopup;
      await expect(skillPage).toHaveURL(skillURL);
      expect(await skillPage.locator("body").textContent()).toContain(skillSource.trimEnd());
      await skillPage.close();
      await expect(next.getByRole("button", { name: L.saveImage })).toBeEnabled();
      expect([...external]).toEqual([]);
    });
  });
}
