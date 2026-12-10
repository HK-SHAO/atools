# Spectrum image format

Spectrum writes indexed PNG for Compact and 16-bit truecolor PNG for Preserve phase. Both are standard [PNG](https://www.w3.org/TR/png-3/) images.

## Geometry

One column represents a frame. One row represents a frequency bin, with DC at the bottom and high frequencies at the top. Cell `(f, k)` is at pixel `(f, bins - 1 - k)`. An optional eight-row parameter ticket sits below the spectrogram.

The source is mono PCM. With window length `N` and hop `H`, frame `f` starts at sample `f * H - N / 2`. Samples outside the source range are zero. Take the forward, unnormalized DFT after multiplying by the periodic Hann window `w[m] = 0.5 - 0.5 * cos(2πm / N)`. Store bins `0..bins-1` from the nonnegative half of the spectrum. The encoder uses `H = N / 4` and emits `floor(max(1, samples) / H) + 1` frames.

## Metadata

The `spectrum` PNG `tEXt` chunk contains a JSON array.

```text
[version, sr, win, hop, frames, bins, samples, bits, ref, exact]
```

| Field | Values |
| --- | --- |
| `version` | 4 for Compact and legacy phase, 5 for 16-bit phase |
| `sr` | Sample rate in Hz, 1–96000 |
| `win` | Transform length, 256/512/1024/2048/4096 |
| `hop` | Frame step in samples, 1–`win` |
| `frames` | 1–65535; at most 16 million cells for Compact or 8 million with phase |
| `bins` | 2–`win / 2 + 1`; with phase, the writer stores the full band |
| `samples` | Output length, at most `min(8000000, (frames - 1) * hop + win)` |
| `bits` | 2/4/8 for Compact, 0 with phase |
| `ref` | dB reference rounded to 0.1 dB |
| `exact` | 0 for Compact, 1 with phase |

The fallback filename ends in `_SR{sr}_N{win}_H{hop}_F{frames}_L{samples}_B{bits}.png`. Version 5 inserts `_P16_R{round(ref * 10)}` before the extension. A reader can use the suffix after a rename that keeps it or a conversion to JPEG or WebP. The visual ticket can recover width, rate, and window for some images without text or filename metadata. See the [ticket implementation](../moon/stub.mbt).

## Compact

Let `X` be an STFT coefficient, `scale = win / 4`, `steps = 2^bits - 1`, and `span = 12 * bits` dB. For nonzero audio, `ref` is the loudest coefficient in `20 * log10(abs(X) / scale)` plus 1 dB. For silence, `ref = 0`.

```text
db = 20 * log10(abs(X) / scale)
q = clamp(round((db - ref + span) * steps / span), 0, steps)
palette[q] = ramp[round(q * 255 / steps)]
magnitude = scale * 10^((ref - span + q * span / steps) / 20)
```

The indexed PNG uses bit depth `bits`. Phase restoration may estimate magnitudes within each quantization interval and infer a compatible phase.

## Preserve phase

A version 5 image has PNG color type 2, 16 bits per channel, and no interlacing. `ref` is the mono PCM peak in dBFS, rounded to a tenth before quantization. For silence, `ref = 0`.

```text
scale = (win / 4) * 10^(ref / 20)
db = 20 * log10(abs(X) / scale)
q = 0 when db < -120, otherwise min(65535, 1 + round((db + 120) * 65534 / 128))
a = round(atan2(imag(X), real(X)) * 65536 / (2π)) mod 65536
```

For `q = 0`, the writer stores `a = 0`. Each channel stores its high byte first. The high bytes show the spectrogram in ordinary image viewers.

| Channel | High byte | Low byte |
| --- | --- | --- |
| R | Red from `ramp[q >> 8]` | `a >> 8` |
| G | `q >> 8` | `q & 255` |
| B | Blue from `ramp[q >> 8]` | `a & 255` |

Recover a zero coefficient for `q = 0`. Otherwise, compute `db = -120 + (q - 1) * 128 / 65534` and `X = scale * 10^(db / 20) * exp(j * 2π * a / 65536)`. Fill the negative-frequency half by conjugation, use the inverse DFT with `1 / win` scaling, multiply by the Hann window again, and overlap-add. Divide each sample by the sum of the squared, overlapping windows. Keep exactly `samples` samples starting at the source origin.

Keep the original PNG for phase restoration. Bit-depth reduction, resampling, or color conversion can change the stored phase. For an edited image with version 5 metadata, the reader can estimate phase from the visible magnitude panel. Older version 4 phase images use two stacked 8-bit planes and remain readable.

## Color ramp

The green channel equals the level. Red and blue use linear interpolation between these `(level, red, blue)` points, rounded to the nearest integer.

```text
(0, 0, 0)       (24, 34, 6)       (64, 110, 22)     (112, 190, 52)
(168, 232, 120) (216, 250, 190)   (255, 255, 255)
```

A transcoded magnitude image can recover the closest ramp level from luma `round(0.299 R + 0.587 G + 0.114 B)`. An ordinary image without metadata uses its brightness and estimated geometry.
