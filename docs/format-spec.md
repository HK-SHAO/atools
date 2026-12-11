# Spectrum image format

Spectrum writes indexed PNG for Compact and 16-bit truecolor PNG for Preserve phase. Both are standard [PNG](https://www.w3.org/TR/png-3/) images.

For prompts, data-only and phase-preserving reference PNGs, and an offline magnitude renderer, see the [Spectrum Image skill](../app/public/skills/spectrum-image/SKILL.md). Regenerate the references from the built-in music-box demo with `node scripts/render-skill-example.ts`.

## Geometry

One logical column represents a frame. One row represents a frequency bin, with DC at the bottom and high frequencies at the top. New exports use `repeat = ceil(320 / frames)` identical pixel columns per frame and are `frames * repeat` pixels wide. Cell `(f, k)` starts at pixel `(f * repeat, bins - 1 - k)`. Earlier exports use `repeat = 1`.

The signature with `atools.shao.fun` and the short ID sits along the bottom edge. Its base height is 16 glyph units for the inline layout and 26 for the stacked layout. Each glyph unit is `clamp(round(width / 360), 2, 6)` pixels. When available, the machine ticket adds eight rows between the spectrum and the text, starting four glyph units below the spectrum. Two copies of the same packet are inset `max(16, floor(width / 16))` pixels from the left and right edges. This placement lets a surviving copy recover the geometry after the text or one side is cropped. Decoders exclude the signature and ticket from audio data. The [signature renderer](../app/lib/export-signature.ts) defines the text layout.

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

The fallback filename ends in `_SR{sr}_N{win}_H{hop}_F{frames}_L{samples}_B{bits}.png`. Version 5 inserts `_P16_R{round(ref * 10)}` before the extension. New Compact files insert `_K{bins}_R{round(ref * 10)}`. Current exports append `_M2` before the extension. A reader can use the suffix after a rename that keeps it or a conversion to JPEG or WebP. A visual ticket can recover frame count, rate, and window without PNG or filename metadata. The packet uses three bits for the window, including 4096. Exact sample length and level reference come from PNG or filename metadata. See the [ticket implementation](../moon/stub.mbt).

### Content ID

The PNG `spectrum-id` text holds a lowercase hexadecimal fingerprint of the logical spectrum. The signature displays its first 16 digits in four uppercase groups. The fingerprint excludes the filename, signature pixels, repeated columns, ticket, and PNG compression.

The UTF-8 hash header is `atools-spectrum-id-v1\n{metadata}\n{planes}\n`. Use the JSON metadata text described above. Plane names are comma-separated and match the order of the payload. Compact uses `levels` and, when present, `cues`. Preserve phase uses `levels,low,angles`. All planes use frame-major order. Angles are unsigned little-endian 16-bit values. The cue plane uses the decoded, interleaved records of six bytes per frame.

With Web Crypto, SHA-256 hashes the header followed by each plane's raw 32-byte SHA-256 digest. Without Web Crypto, the writer uses the 16-digit FNV-1a-64 of the header followed by the raw planes in order. Phase reconstruction uses its own pixel integrity checks independently of the ID.

## Compact

Let `X` be an STFT coefficient, `scale = win / 4`, `steps = 2^bits - 1`, and `span = 12 * bits` dB. For nonzero audio, `ref` is the loudest coefficient in `20 * log10(abs(X) / scale)` plus 1 dB. For silence, `ref = 0`.

```text
db = 20 * log10(abs(X) / scale)
q = clamp(round((db - ref + span) * steps / span), 0, steps)
palette[q] = ramp[round(q * 255 / steps)]
magnitude = scale * 10^((ref - span + q * span / steps) / 20)
```

The indexed PNG uses bit depth `bits`. Phase restoration may estimate magnitudes within each quantization interval and infer a compatible phase.

New Compact exports may include a private PNG ancillary chunk named `spHC`. It stores up to two phase measurements per frame. The last letter marks the chunk unsafe to copy after editing the image. A reader can ignore it and read the magnitude PNG normally.

The chunk starts with version byte `1`, followed by the big-endian CRC32 of the ASCII metadata array concatenated with the frame-major 8-bit magnitude levels. The rest is a zlib stream that inflates to `frames * 6` bytes. There are two lanes in sequence. Each lane holds three planes of `frames` bytes.

| Plane | Value |
| --- | --- |
| 0 | Low byte of `bin + 1` |
| 1 | High nibble of `bin + 1` in bits 0–3. Bits 4 and 5 indicate whether the measured phase of the preceding or following bin is close to the opposite direction |
| 2 | Eight-bit phase code minus the prediction, modulo 256 |

A zero bin code means that the record is absent. The phase code represents one turn over 256 steps. Within each lane, if a nonzero bin matches the previous frame, predict the angle as the previous angle plus the previous measured step. Otherwise predict zero and reset the step after reading the angle. If the checksum, geometry or records fail validation, discard the cue chunk.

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

New exports also include an optional `spectrum-crc` PNG `tEXt` chunk. It stores one eight-digit hexadecimal PNG CRC-32 per tile, concatenated in raster order. Tile width is `max(32, ceil(frames / 16))` and tile height is `max(32, ceil(bins / 8))`. Feed each tile's six bytes per logical pixel in raster order before PNG filtering. The repeated columns, signature, and parameter ticket are outside the checksum. A changed tile can lose its phase independently of tiles that still match. With a recognized ticket and a fully matching checksum at the original image width, a reader can recover the original phase and magnitude codes while inferring playback settings.

Keep the original PNG for phase restoration. Bit-depth reduction, resampling, or color conversion can change the stored phase. For an edited image with version 5 metadata, the reader can estimate phase from the visible magnitude panel. Older version 4 phase images use two stacked 8-bit planes and remain readable.

## Color ramp

The green channel equals the level. Red and blue use linear interpolation between these `(level, red, blue)` points, rounded to the nearest integer.

```text
(0, 0, 0)       (24, 34, 6)       (64, 110, 22)     (112, 190, 52)
(168, 232, 120) (216, 250, 190)   (255, 255, 255)
```

A transcoded magnitude image can recover the closest ramp level from luma `round(0.299 R + 0.587 G + 0.114 B)`. An ordinary image without metadata uses its brightness and estimated geometry.
