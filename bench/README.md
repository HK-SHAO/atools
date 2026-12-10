# Release checks

```sh
pnpm check
pnpm kernel
pnpm perf
pnpm exec playwright install --only-shell chromium firefox webkit
pnpm test:browser
```

On Linux, add `--with-deps` to the Playwright install command if browser system libraries are missing.

| Check | Coverage |
| --- | --- |
| `quality` | Reference PCM versus reconstructed sound across five FFT windows, the bundled demo, quiet inputs, and odd or single-sample clips. Exercises actual PNG export and reopen. |
| `kernel` | Resample, encode, and restore timings for tones and broadband audio across sample rates. Reports median latency and checks that repeated runs release jobs and leave Wasm memory at its warmed size. |
| `perf` | Bounded tap tables versus direct resampling, including coprime rates that would otherwise recompute weights |
| `test:browser` | Conversion and downloads on Chromium, Firefox, and WebKit. Covers rapid file replacement, cancellation, settings drafts, keyboard and pointer seeking, touch scrolling, playback cleanup, and offline reload at root and subpath. |

The PNG phase-preserving check uses SNR without shifting the output. Compact mode is evaluated with spectral and envelope metrics because magnitude alone does not determine the original waveform. Run `node bench/quality.ts --json=/tmp/spectrum-quality.json` to save measurements for comparison.

Kernel timings depend on the host. Run the timing checks on an otherwise idle machine. To run one browser project, pass `--project firefox`, `--project chromium-touch`, or another configured name to `pnpm test:browser`.

Run `node --cpu-prof --cpu-prof-dir=/tmp bench/kernel.ts` to sample hot functions. For Apple silicon hardware counters, record the same workload with the CPU Counters template in Instruments. Compare the same input, runtime, and warmup on both builds.

If Firefox reports a missing profile on macOS, set `CFFIXED_USER_HOME` to an empty temporary directory for the test run. [Playwright issue](https://github.com/microsoft/playwright/issues/42768)
