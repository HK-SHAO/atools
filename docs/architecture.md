# Architecture

Spectrum is a static PWA. The main thread handles file selection, playback, rendering, and Web Audio decoding for WAV and browser-provided formats. A module Worker decodes MP3, FLAC, Ogg Vorbis, Opus, and AMR incrementally. It reads the primary audio track of MP4, MOV, WebM, and Matroska by byte range, using WebCodecs and software decoders for AAC and ALAC. It also handles resampling, STFT, image conversion, reconstruction, and verification. The Worker alone loads the MoonBit Wasm kernel.

```text
Audio / image → React and Web Audio → Pipeline Worker → MoonBit Wasm
                                       ↓
                                 Image / PCM
```

`app/ui/pipeline.ts` runs jobs serially. Cancelling an active job terminates its Worker and preserves unrelated queued jobs. Completed buffers transfer ownership, and an idle Worker releases its Wasm heap. A Worker failure rejects outstanding requests so the next request can reconnect.

The workbench publishes one completed result at a time. Settings are edited locally and applied as one conversion. Cancellation and failed replacement preserve the last result. The Worker renders the built-in demo directly to PCM for preview, WAV export, and spectrogram generation. Audio reconstruction runs on demand.

`app/lib/dsp.ts` checks the Wasm ABI version and memory layout. The kernel owns FFT plans and job storage. JavaScript borrows typed views while the owning slot or job is open and reacquires them after a call or yield that could grow memory. Compact restoration stages byte levels and a magnitude table once, then reuses the same job for phase initialization and synthesis.

The service worker verifies each precached response against the build. It opens the workbench from cache, so startup does not wait for the network. The HTML and assets stay on the same release until its tabs close and the next release takes control. Each deployment path has a separate cache.

| Path | Responsibility |
| --- | --- |
| `app/lib/` | Audio, images, formats, DSP bindings, and localization |
| `app/ui/` | Workbench, playback, and pipeline |
| `moon/` | Numeric kernel and white-box tests |
| `scripts/` | MoonBit and production build integration |
| `bench/` | Quality, performance, and browser checks |

See the [format specification](format-spec.md) for interoperability and the [algorithms](algorithms.md) for implementation trade-offs. The kernel's package and API are available on [Mooncakes](https://mooncakes.io/docs/HK-SHAO/dsp).
