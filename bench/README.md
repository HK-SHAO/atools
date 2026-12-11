# Release checks

```sh
pnpm check
pnpm kernel
pnpm perf
pnpm exec playwright install --only-shell chromium firefox webkit
pnpm test:browser
```

On Linux, add `--with-deps` to the Playwright install command if browser system libraries are missing. Playback tests need an audio output. The [CI workflow](../.github/workflows/ci.yml) sets up a PulseAudio null sink on headless Ubuntu and retains browser traces on failure.

| Check | Coverage |
| --- | --- |
| `quality` | Original PNG round trips across five FFT windows, clean and impaired magnitude data, and partial phase. Includes the bundled audio, AMR speech, sparse impulses, cutoff chirps, quiet signals, and odd or single-sample clips. |
| `kernel` | Resample, encode, and restore timings for tones and broadband audio across sample rates. Reports median latency and checks that repeated runs release jobs and leave Wasm memory at its warmed size. |
| `perf` | Bounded tap tables versus direct resampling, including coprime rates that would otherwise recompute weights |
| `test:browser` | Conversion and downloads on Chromium, Firefox, and WebKit. Covers rapid file replacement, cancellation, settings drafts, keyboard and pointer seeking, touch scrolling, playback cleanup, and offline reload at root and subpath. |

PNG checks compare PCM at the original sample positions. Magnitude-only cases use spectral convergence, log-spectral distance, Bark-band distance, and envelope agreement because magnitude does not uniquely identify the waveform. The measured waveform and envelope lags are reported in milliseconds, with positive values indicating delayed output. Impulse cases also report the worst peak displacement and the fraction of energy outside each impulse's ±5 ms window, in dB. Bark-band distance is a perceptual proxy.

The Compact cue pairs export and reopen actual 2-bit and 8-bit PNGs with the same magnitudes. They compare zero-lag SNR and report the extra PNG bytes from storing the cues.

Run `node bench/quality.ts --json=/tmp/spectrum-quality.json` to save measurements. The synthesis column reports one elapsed-time observation per case. Use `pnpm kernel` for warmed median timings and allocation budgets.

Kernel timings depend on the host. Run the timing checks on an otherwise idle machine. To run one browser project, pass `--project firefox`, `--project chromium-touch`, or another configured name to `pnpm test:browser`.

Run `node --cpu-prof --cpu-prof-dir=/tmp bench/kernel.ts` to sample hot functions. For Apple silicon hardware counters, record the same workload with the CPU Counters template in Instruments. Compare the same input, runtime, and warmup on both builds.

If Firefox reports a missing profile on macOS, set `CFFIXED_USER_HOME` to an empty temporary directory for the test run. [Playwright issue](https://github.com/microsoft/playwright/issues/42768)
