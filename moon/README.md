# Spectrum DSP

`HK-SHAO/dsp` is the MoonBit kernel behind Spectrum, a browser tool that turns audio into spectrogram PNGs and restores audio from them. Spectrum runs the kernel locally in a Web Worker.

[Try Spectrum](https://atools.shao.fun/) · [MoonBit source](https://github.com/HK-SHAO/atools/tree/main/moon) · [Algorithms](https://github.com/HK-SHAO/atools/blob/main/docs/algorithms.md)

The kernel provides in-place complex FFTs, one-sided real inverse FFTs, and cached Hann windows for lengths 256, 512, 1024, 2048, and 4096. Its phase recovery combines PGHI initialization with RTISI-LA reconstruction. It also reads and writes the luminance code that carries metadata in Spectrum PNGs. See the [PNG format specification](https://github.com/HK-SHAO/atools/blob/main/docs/format-spec.md).

## Use from MoonBit

Install the module in a MoonBit project.

```sh
moon add HK-SHAO/dsp@0.2.0
```

Import the root package in an executable package's `moon.pkg`.

```moonbit
import {
  "HK-SHAO/dsp" @dsp,
}

pkgtype(kind: "executable")
```

Run this impulse round trip from that package with `moon run . --target wasm`. Both lines print `1`.

```moonbit
fn main {
  let slot = @dsp.slot_open(256)
  if slot < 0 {
    abort("Could not open an FFT workspace")
  }
  defer @dsp.slot_close(slot)

  let data = @dsp.slot_mem_of(slot)
  data[0] = 1.0
  @dsp.forward(slot)
  println(data[1])
  @dsp.inverse(slot)
  println(data[0])
}
```

An FFT slot starts zeroed. For a transform of length `n`, the first `n` doubles are real and the next `n` are imaginary. Release the slot after reading or copying the result.

## Embed the WebAssembly kernel

Build from the module root, `moon/` in the Spectrum repository.

```sh
moon build --release --deny-warn --target wasm
```

Load `_build/wasm/release/build/dsp.wasm` with `WebAssembly.instantiate(bytes, {})`. The module exports `memory` and `dsp_*` functions. Version 0.2.0 uses host ABI 12, superseding ABI 7 in 0.1.4. Check `dsp_abi()` before processing and upgrade the kernel and host adapter together. Spectrum's [host adapter](https://github.com/HK-SHAO/atools/blob/main/app/lib/dsp.ts) contains the function signatures, startup memory probe, and typed views.

| Storage | Ownership |
| --- | --- |
| FFT plan | One read-only plan per supported length, cached for the kernel instance |
| FFT slot | One mutable workspace from a six-slot pool. Use `dsp_slot_close` when finished. |
| Job arena | Double and byte segments for a single job. Release generic arenas with `dsp_job_close` and RTISI jobs with `dsp_rtisi_close`. |

Check each allocator's return value. Slot allocation returns a negative status on failure. An arena handle of `0` means allocation failed. Raw memory exports return byte addresses borrowed from the kernel. Reacquire typed views from `memory.buffer` after any operation that can grow linear memory or after yielding to another job. Never use a borrowed address after its owner closes.

The standalone ABI uses the `wasm` target. MoonBit callers can use the numeric API on `wasm`, `wasm-gc`, `js`, and `native`.

## Verify locally

```sh
moon test --release --deny-warn --target wasm
moon check --deny-warn --target js
moon check --deny-warn --target native
moon fmt --check
```

Use Spectrum's [build guide](https://github.com/HK-SHAO/atools/blob/main/docs/build.md) for the pinned compiler and [benchmark guide](https://github.com/HK-SHAO/atools/blob/main/bench/README.md) for reconstruction quality and performance checks.

Licensed under [GPL-3.0-only](https://github.com/HK-SHAO/atools/blob/main/LICENSE).
