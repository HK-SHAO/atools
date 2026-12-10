declare const PRECACHE: { version: string; files: [path: string, integrity: string][] };

interface Lifecycle extends Event {
  waitUntil(task: Promise<unknown>): void;
}

interface FetchEvent extends Lifecycle {
  request: Request;
  respondWith(response: Response | Promise<Response>): void;
}

interface WorkerScope {
  location: URL;
  clients: { claim(): Promise<void> };
  addEventListener(type: "install" | "activate", listener: (event: Lifecycle) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEvent) => void): void;
}

const scope = self as unknown as WorkerScope;
const base = new URL("./", scope.location.href);
const index = new URL("index.html", base);
const prefix = `atools:${scope.location.pathname}:`;
const { version, files } = PRECACHE;
const cacheName = prefix + version;
const shell = new Map(files.map(([file, integrity]) => [
  file === "index.html" ? base.href : new URL(file, base).href,
  integrity,
]));
const cached = (request: RequestInfo) => caches.match(request, { cacheName, ignoreVary: true });

async function navigate(request: Request): Promise<Response> {
  const response = await fetch(request).catch(() => Response.error());
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 500)) return response;
  const fallback = await cached(base.href);
  return fallback?.redirected ? new Response(fallback.body, fallback) : fallback ?? response;
}

scope.addEventListener("install", event => {
  event.waitUntil((async () => {
    const exists = await caches.has(cacheName);
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll(Array.from(shell, ([url, integrity]) =>
        new Request(url, { cache: "reload", integrity })));
    } catch (error) {
      if (!exists) await caches.delete(cacheName);
      throw error;
    }
  })());
});

scope.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
    await scope.clients.claim();
  })());
});

scope.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("range")) return;

  const url = new URL(request.url);
  if (url.origin !== base.origin) return;
  if (request.mode === "navigate") {
    if (url.pathname === base.pathname || url.pathname === index.pathname) {
      event.respondWith(navigate(request));
    }
  } else if (shell.has(request.url)) {
    event.respondWith(cached(request).then(hit => hit ?? fetch(request)));
  }
});
