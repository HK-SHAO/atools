# Spectrum

[![CI](https://github.com/HK-SHAO/atools/actions/workflows/ci.yml/badge.svg)](https://github.com/HK-SHAO/atools/actions/workflows/ci.yml)

[Open Spectrum](https://atools.shao.fun) · [Agent Skill](app/public/skills/spectrum/SKILL.md)

Turn audio into a shareable spectrogram, or turn an image into sound. Files stay on your device. Once loaded, Spectrum works offline.

![Spectrum workbench](docs/screenshot.webp)

Open or drop a file, or choose **Try demo**. Click, tap, drag, or use the arrow keys on the spectrogram to seek. **Play** previews the reconstructed audio.

Audio files produce a spectrogram PNG. Choose **Compact** for a smaller file or **Preserve phase** for a closer audio reconstruction. Keep the original PNG to retain phase. Open a PNG, JPEG, or WebP to preview it as sound and download a 24-bit WAV.

## Agent Skill

Add the [Spectrum skill](https://atools.shao.fun/skills/spectrum/SKILL.md) to your agent's skills directory as `spectrum/SKILL.md`. For a quick test, ask your browser-capable agent to convert `voice.wav` to a phase-preserving PNG and save the reconstructed WAV.

## Development

Install [Node.js](https://nodejs.org/), [pnpm](https://pnpm.io/installation), and [MoonBit](https://www.moonbitlang.com/download/). Use the versions declared by the project.

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm check
```

- [Build and deployment](docs/build.md)
- [Architecture](docs/architecture.md)
- [Image format specification](docs/format-spec.md)
- [DSP algorithms](docs/algorithms.md)

Distributed under [GPL-3.0-only](LICENSE).
