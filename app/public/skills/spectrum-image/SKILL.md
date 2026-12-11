---
name: spectrum-image
description: Generate importable Spectrum spectrograms for any sound or sound art. Use for direct image generation, selecting playback geometry, or encoding an authored magnitude field as a Compact PNG.
license: GPL-3.0-only
---

# Generate a Spectrum image

Use the requested sound as the creative brief. Sound sources, shapes intended to be heard, color, texture, dynamics, canvas proportions, and duration are creative choices.

## Raster prompt

Read this Skill as text and pass the instruction below directly to the image model with the sound brief. Add a pixel grid when timing or pitch needs to match the brief.

```text
Return one image file. Its entire rectangle, edge to edge, is a single
continuous field of sound energy. Time increases uniformly from left to
right. Frequency is linear, from 0 Hz on the bottom row to the highest
frequency on the top row. Visible brightness represents magnitude, with
black at the floor.

Interpret the sound brief as audible events on the same time axis. Use
silence for any intended gaps. Omit everything added for presentation,
including text, numbers, axes, ticks, grids, panels, dividers, frames,
margins, legends, decorative icons, controls, watermarks, IDs and footers.
```

### Use a reference image

Treat a reference as guidance for the requested acoustic texture or palette. Attach only its sound data rectangle. Crop away axes, labels, borders and export footers before sending it to the model. If the data region cannot be isolated, describe the relevant traits in text. Explicitly pass on which traits to borrow. The [data-only reference PNG](assets/ode-to-joy-data.png) is ready to attach.

### Validate the returned raster

Inspect the actual file, including all four edges and the spaces between events. Any annotation, layout graphic, copied footer, or warped frequency grid is a failed output even if Spectrum opens the file. Regenerate with the data-only instruction if unwanted elements enter the signal or the mapping is wrong. Crop only separable outer trim, then check the final dimensions and mapping. Put any explanation, legend, time cues, or filename in the accompanying message.

Spectrum reads PNG, JPEG, and WebP. PNG preserves the raster losslessly. An ordinary image imports with inferred playback settings. Use the filename below to supply your own settings even when the generator cannot write PNG metadata.

## Specify the playback grid

For one pixel per time-frequency cell, use the actual image width `F` and height `K`. With the origin at the top left, column `x` is `x × H / SR` seconds and row `y` is `(K − 1 − y) × SR / N` Hz.

- `SR` is the integer sample rate in Hz, from 1 to 96,000. `N` is the transform size, one of 256, 512, 1024, 2048, or 4096. Choose `N` so `2 ≤ K ≤ N/2 + 1` and the top row covers the intended band.
- `H` is the integer step in samples, from 1 to `N`. Smaller steps give more overlap. `L` is the output length in samples, from 1 to `min(8000000, (F − 1) × H + N)`. For duration `D`, use `L = round(D × SR)` and start with `H = round(L / (F − 1))` when `F > 1`. Adjust the grid if those values are outside the limits or leave gaps in the intended sound.
- For direct raster import without resizing, keep `F × K ≤ 16,000,000` and each side at most 16,384 pixels.

```text
<title>_SR<SR>_N<N>_H<H>_F<F>_L<L>_B8_K<K>_R0.png
```

Replace the placeholders with the actual values and keep the file's real extension. If the generator returns a different size, recompute the mapping for that grid and check the resulting positions. Provide the filename separately if needed.

## Optional resources

- For exact Compact PNGs from sound events or a magnitude matrix, see the [offline renderer and encoding reference](references/compact.md). Spectrum estimates phase from magnitude images.
- For fidelity to a specific waveform, use a Preserve phase encoder on the waveform's complex coefficients and keep the original 16-bit PNG bytes. The [playable *Ode to Joy* export](assets/ode-to-joy.png) includes a footer. Attach the data-only version if using this example as a visual reference.
