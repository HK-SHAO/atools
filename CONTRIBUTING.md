# Contributing to Spectrum

Issues and pull requests are welcome in English or Chinese. Use the [bug report or feature request form](https://github.com/HK-SHAO/atools/issues/new/choose). For private vulnerability reports, use the [security policy](SECURITY.md).

## Develop and test

Follow the [build guide](docs/build.md) to install the pinned tools and start the app. The [architecture guide](docs/architecture.md) explains the browser, Worker, and Wasm boundaries.

Run `pnpm check` locally for code changes. Use the [browser and benchmark guide](bench/README.md) for changes to the UI, playback, file handling, or DSP. Test visible changes with keyboard and touch, including narrow screens. Compare DSP results on the same inputs and settings.

## Open a pull request

Describe what changed and how you checked it. Link related issues and use matched before-and-after captures for visual changes. Update English and Chinese strings together. Record the source, license, and attribution for new third-party material and embedded codecs in the [third-party notices](THIRD_PARTY_NOTICES.md).

Contributions are accepted under the [project license](LICENSE). Follow the [code of conduct](CODE_OF_CONDUCT.md) in project spaces.
