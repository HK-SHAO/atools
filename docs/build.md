# Build and deploy

Use the Node.js and pnpm versions declared in the project and install the MoonBit version in [`.moon-version`](../.moon-version). The build supports a workspace installation under `.cache/moon`. Set `MOON` or `MOON_HOME` to select another compiler.

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm build
pnpm preview
```

Vite+ runs lint, tests, and the Vite build. Development uses HMR and does not register a service worker. Production writes `dist/` with relative asset URLs, a versioned precache, and a separate Wasm module loaded by the pipeline Worker. The same directory includes `LICENSE` and `THIRD_PARTY_LICENSES.md`.

Deploy `dist/` as static files over HTTPS. Preserve the output paths and bytes, and serve the service worker and HTML with revalidation. Serve Wasm as `application/wasm` and the web manifest as `application/manifest+json`.

For Cloudflare Workers static assets, run `pnpm deploy` with an authenticated Wrangler session. Keep automatic analytics and script injection disabled so the deployment matches the content security policy in `dist/_headers`.

When updating MoonBit, refresh the compiler and core archive checksums in the [CI workflow](../.github/workflows/ci.yml). Update [`licenses/embedded.md`](../licenses/embedded.md) when changing MoonBit or a bundled codec.

Browser checks exercise Chromium, Firefox, and WebKit. Spectrum uses module Workers, WebAssembly SIMD, Web Audio, resizable ArrayBuffers, OffscreenCanvas, Compression Streams, and modern CSS. AAC and ALAC decoding depend on the browser and operating system. Offline use requires a service worker and a secure context.

See the [browser and benchmark commands](../bench/README.md) for release verification.
