# Compact PNG

Use [render.py](../scripts/render.py) to generate synthetic magnitude events offline with Python 3 and the standard library. Save an event plan as JSON and write a PNG.

```sh
python3 scripts/render.py plan.json output
```

```json
{
  "frames": 1024,
  "events": [
    {"kind":"harmonic","start":0.2,"end":0.8,"start_hz":800,"end_hz":2400,"harmonics":1,"db":-9},
    {"kind":"noise","start":1.0,"end":1.2,"low_hz":400,"high_hz":6000,"db":-24}
  ]
}
```

The helper uses 48 kHz with a 1024-sample transform, 256-sample steps, and 512 frequency rows. These settings and the event types are specific to the helper. It accepts 320–8192 frames (default 1024) and at most 64 events. Event times are in seconds, must span at least one step and fit within `(frames − 1) × 256 / 48000`. Frequencies are 46.875–23,953.125 Hz. Levels are −96 to 0 dB. Harmonic events support 1–32 harmonics. Events fade in and out, and the strongest event wins at each overlapping pixel.

## Encode a magnitude matrix

Use the [playback grid](../SKILL.md#specify-the-playback-grid) with any magnitude matrix. For Compact v4 at 8 bits, write an indexed PNG with color type 3, width `F`, height `K`, 256 palette entries, and a PNG `tEXt` entry named `spectrum` containing the JSON array `[4,SR,N,H,F,K,L,8,ref,0]`. Write frame 0 to `F − 1` left to right, with bin `K − 1 − y` in row `y`.

Map a dB level to palette index `clamp(round((dB − ref + 96) × 255 / 96), 0, 255)`. For each index, green equals the index. Linearly interpolate red and blue, rounding to the nearest integer, between these `(index, red, blue)` anchors.

```text
(0,0,0) (24,34,6) (64,110,22) (112,190,52) (168,232,120) (216,250,190) (255,255,255)
```

Use standard PNG chunks and CRCs. Content IDs, phase cues, and footers are optional. The [format specification](https://github.com/HK-SHAO/atools/blob/main/docs/format-spec.md) covers the other encodings.
