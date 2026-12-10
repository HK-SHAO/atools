import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import { preview } from "vite";
import { strings } from "../app/lib/i18n.ts";

const root = resolve(import.meta.dirname, "..");
export const L = strings("en");
export const timeline = (page: Page) => page.getByRole("slider", { name: L.timeline });

interface Site {
  url: string;
  stop: () => Promise<void>;
  update: (variant?: "next" | "damaged") => void;
  failNavigation: (status: number) => void;
}

export const test = base.extend<{ site: Site; basePath: string }>({
  basePath: ["/", { option: true }],
  site: async ({ basePath }, use) => {
    const dist = resolve(root, process.env.ATOOLS_TEST_DIST ?? "dist");
    const [worker, index, policy] = await Promise.all([
      readFile(resolve(dist, "sw.js"), "utf8"),
      readFile(resolve(dist, "index.html"), "utf8"),
      readFile(resolve(dist, "_headers"), "utf8"),
    ]);
    const nextIndex = index.replace("<head>", '<head><meta name="release" content="next" />');
    const integrity = (content: string) => `sha256-${createHash("sha256").update(content).digest("base64")}`;
    const version = worker.match(/\bversion:\s*[`'"]([0-9a-f]{24})[`'"]/)?.[1];
    const currentHash = integrity(index);
    const nextHash = integrity(nextIndex);
    if (!version || !worker.includes(currentHash) || nextHash === currentHash)
      throw new Error("Missing precache manifest in production build");
    const nextVersion = createHash("sha256").update(nextIndex).digest("hex").slice(0, 24);
    const nextWorker = worker.replaceAll(version, nextVersion).replaceAll(currentHash, nextHash);
    const headers = Object.fromEntries(Array.from(
      policy.split(/\r?\n\r?\n/, 1)[0]!.matchAll(/^  ([^:\r\n]+): ([^\r\n]+)/gm),
      ([, name, value]) => [name!, value!],
    ));
    if (!headers["Content-Security-Policy"]) throw new Error("Production CSP is missing");
    let updated: "next" | "damaged" | null = null;
    let failedNavigation = 0;
    const server = await preview({
      configFile: false,
      root,
      base: basePath,
      build: { outDir: dist },
      clearScreen: false,
      preview: { host: "127.0.0.1", port: 0, strictPort: true, headers },
      plugins: [{
        name: "browser-fixture",
        configurePreviewServer({ middlewares }) {
          middlewares.use((req, res, next) => {
            if (failedNavigation && req.url === basePath) {
              res.writeHead(failedNavigation, { "Content-Type": "text/html", "Cache-Control": "no-store" });
              res.end("<!doctype html><title>Origin error</title>");
            } else if (updated && req.url === `${basePath}sw.js`) {
              res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
              res.end(updated === "damaged" ? `${nextWorker}\n// incomplete deployment\n` : nextWorker);
            } else if (req.url === `${basePath}index.html`) {
              res.writeHead(307, { Location: basePath, "Cache-Control": "no-store" });
              res.end();
            } else if (updated && req.url === basePath) {
              res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
              res.end(updated === "damaged" ? index : nextIndex);
            } else if (req.url === `${basePath}missing-chunk.js` || req.url === `${basePath}cache-control.html`) {
              res.writeHead(200, { "Content-Type": "text/html" });
              res.end("<!doctype html><title>SPA fallback</title>");
            } else next();
          });
        },
      }],
    });
    const stop = async () => {
      if (!server.httpServer.listening) return;
      await new Promise<void>((done, reject) => {
        server.httpServer.close(err => err ? reject(err) : done());
        if ("closeAllConnections" in server.httpServer) server.httpServer.closeAllConnections();
      });
    };
    try {
      const url = server.resolvedUrls?.local[0];
      if (!url) throw new Error("Vite preview has no local URL");
      await use({
        url, stop,
        update: (variant = "next") => { updated = variant; },
        failNavigation: status => { failedNavigation = status; },
      });
    } finally {
      await stop();
    }
  },
});

export async function openDemo(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.getByRole("button", { name: L.demo }).click();
  await expect(timeline(page)).toBeVisible();
}
