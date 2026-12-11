# Build and deploy

Use Node.js from [`.node-version`](../.node-version) and pnpm from [`package.json`](../package.json). If pnpm is missing, run `npm install --global pnpm@12.28.0` in your Node environment.

The bootstrap script installs the pinned MoonBit compiler and core into the checkout's `.cache/moon` directory and checks both archive hashes. It supports Apple silicon macOS and x86-64 or ARM64 Linux. On other platforms, use the [MoonBit installation guide](https://www.moonbitlang.com/download) and set `MOON_HOME` or `MOON` to a toolchain matching [`.moon-version`](../.moon-version).

```sh
bash scripts/install-moon.sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the localhost URL printed by Vite. To serve the production build locally, use a separate terminal.

```sh
pnpm build
pnpm preview
```

Vite+ runs lint, tests, and the Vite build. Development uses HMR and does not register a service worker. Production writes `dist/` with relative asset URLs, a versioned precache, and a separate Wasm module loaded by the pipeline Worker. The same directory includes `LICENSE` and `THIRD_PARTY_LICENSES.md`.

## Self-hosting

Deploy `dist/` as static files over HTTPS. Preserve the output paths and bytes. Use [`dist/_headers`](../app/public/_headers) as the reference for response headers if your host uses a different configuration syntax. Serve HTML and the service worker with revalidation, Wasm as `application/wasm`, the web manifest as `application/manifest+json`, and the agent skill as `text/markdown`. Use the complete output of one build for each deployment.

For Cloudflare Workers static assets, run `pnpm deploy` with an authenticated Wrangler session. Keep automatic analytics and script injection disabled so the deployment matches the content security policy in `dist/_headers`.

For a distributed build, make its matching source and build instructions available alongside it. Set `VITE_SOURCE_URL` to the public URL of the exact source revision before building so the **Source** link in the app points there. Tagged CI builds set this automatically.

Browser checks exercise Chromium, Firefox, and WebKit. Spectrum uses module Workers, WebAssembly SIMD, Web Audio, resizable ArrayBuffers, OffscreenCanvas, Compression Streams, and modern CSS. AAC and 16/24-bit mono or stereo ALAC have software decoders. Support for other tracks inside media containers can depend on the browser. Offline use requires a service worker and a secure context.

## Maintainer checks

The [CI workflow](../.github/workflows/ci.yml) checks TypeScript and builds the site. Use the [local checks](../bench/README.md) to verify browser behavior, DSP quality, and dependencies. When updating MoonBit, change [`.moon-version`](../.moon-version) and the archive hashes in [`scripts/install-moon.sh`](../scripts/install-moon.sh) together. Update [the third-party notices](../THIRD_PARTY_NOTICES.md) when changing bundled third-party code or media.

The AAC dependency is patched to use FAAD2 2.11.4. To regenerate the payload, activate the official Emscripten 4.0.7 SDK and run `bash scripts/rebuild-aac-wasm.sh /tmp/EmscriptenWasm.js` with Node.js 20.18.0, npm, Python 3, and Make. The current payload has SHA-256 `bd1efe6baea2de5453b3e437078b2babfde94d60ce49c09b078a7ed7eec8e6b7`. Use `pnpm patch @wasm-audio-decoders/aac@0.0.1`, replace `src/EmscriptenWasm.js` in the patch directory, and run `pnpm patch-commit` on that directory.

## Releases

1. Update the version in `package.json` and move the `Unreleased` entries in [`CHANGELOG.md`](../CHANGELOG.md) under that version. Run the [local checks](../bench/README.md) for the release commit.
2. Create and push an annotated `v<version>` tag for that commit. The tagged CI run verifies the version, builds the site with a source link pinned to the commit, and uploads the static archive and `SHA256SUMS`.
3. Download the artifact and check it with `sha256sum -c SHA256SUMS` or `shasum -a 256 -c SHA256SUMS`. Extract it into an empty `dist/`, smoke-test it with `pnpm preview`, and attach the archive and checksum when publishing the [GitHub release](https://github.com/HK-SHAO/atools/releases). To deploy those verified files to Cloudflare, run `pnpm exec wrangler deploy --config cloudflare/wrangler.jsonc`.

## Mooncakes releases

[HK-SHAO/dsp](https://mooncakes.io/docs/HK-SHAO/dsp) ships the MoonBit source from `moon/` and has its own version in `moon/moon.mod`. Validate the module and review the archive with the pinned toolchain before publishing. Run `moon login` if the publishing account is signed out.

```sh
moon_sdk=$(bash scripts/install-moon.sh)
export MOON_TOOLCHAIN_ROOT="$moon_sdk"
"$moon_sdk/bin/moon" -C moon package --list
"$moon_sdk/bin/moon" -C moon publish --dry-run
"$moon_sdk/bin/moon" -C moon publish
```
