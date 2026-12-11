# Spectrum

[![CI](https://github.com/HK-SHAO/atools/actions/workflows/ci.yml/badge.svg)](https://github.com/HK-SHAO/atools/actions/workflows/ci.yml)

[Open Spectrum](https://atools.shao.fun/) · [Agent Skills](#agent-skills) · [DSP on Mooncakes](https://mooncakes.io/docs/HK-SHAO/dsp) · [简体中文](README.zh-CN.md)

Turn audio into a shareable spectrogram, or turn an image into sound. Files stay on your device. Spectrum works offline once its cache is ready.

[![The Spectrum demo with a spectrogram, PNG settings, and export controls](docs/screenshot.webp)](https://atools.shao.fun/)

## Try it

Open or drop a file, or choose **Try demo** to synthesize a music-box arrangement of *Ode to Joy* on your device. Use **Play** to preview the audio. Click, tap, drag, or use the arrow keys on the spectrogram to seek.

- **Audio → PNG.** Open WAV, MP3, FLAC, Ogg Vorbis, Opus, AMR, AAC, or M4A with AAC or ALAC. Choose **Compact** for a smaller PNG or **Preserve phase** for a closer reconstruction. Keep the original PNG to retain phase.
- **Video → PNG.** Open MP4, MOV, WebM, or MKV to use its primary audio track. Codec support varies by browser.
- **Image → WAV.** Open PNG, JPEG, or WebP to hear it as sound and save a mono 24-bit WAV.

## Agent Skills

Save the Spectrum skill as `spectrum/SKILL.md` in your agent's skills directory. Try asking your browser-capable agent to convert `voice.wav` to a phase-preserving PNG and save the reconstructed WAV. [Spectrum skill](https://atools.shao.fun/skills/spectrum/SKILL.md)

Generate importable spectrograms from a description using a prompt, reference images, or a standalone offline renderer. [Spectrum Image skill](https://atools.shao.fun/skills/spectrum-image/SKILL.md)

## Development

Use the project's pinned Node.js and pnpm versions. The installer sets up MoonBit for the checkout. [Build and deployment guide](docs/build.md)

```sh
git clone https://github.com/HK-SHAO/atools.git
cd atools
bash scripts/install-moon.sh
pnpm install --frozen-lockfile
pnpm dev
```

Spectrum is a static web app with a MoonBit WebAssembly DSP kernel. Its image format is documented for independent implementations. [Architecture](docs/architecture.md) · [Image format specification](docs/format-spec.md) · [DSP algorithms](docs/algorithms.md)

## Contributing

Issue reports and pull requests are welcome. Use the security policy for private vulnerability reports. [Contribution guide](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md)

Spectrum is licensed under GPL-3.0-only. [License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
