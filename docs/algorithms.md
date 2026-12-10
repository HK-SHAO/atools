# Algorithms

Spectrum downmixes to mono and resamples only as needed. The resampler uses bounded windowed-sinc polyphase tables. The centered Hann STFT calculates each frame once. FFT plans are created on demand and store swap pairs and twiddles for reuse. Windows from 256 to 4096 samples trade time resolution for frequency resolution.

## Restoration

| Input | Restoration |
| --- | --- |
| Phase-preserving PNG | Inverse STFT from 16-bit magnitude and phase |
| Compact or edited image | Phase gradient heap integration (PGHI) and RTISI-LA in one Wasm workspace |
| Refine phase | More RTISI-LA iterations and budgeted fast Griffin–Lim |

Compact reconstruction reads indexed byte levels through a magnitude table. PGHI shares one log value per level, and RTISI-LA keeps projected bins in a ring as frames advance. Low-bit-depth estimates stay within bounded magnitude intervals. Older images with partial phase can use it as a confidence-weighted reference. Griffin–Lim applies momentum after overlap-add and uses periodic overlap weights. Digital silence and single-frame clips take dedicated paths. WAV export writes signed 24-bit PCM.

Verification measures spectral distance and envelope similarity for magnitude-only input. With preserved phase, it measures correlation and SNR at the original sample positions. The [format specification](format-spec.md) describes the interchange format. The [benchmark guide](../bench/README.md) lists reproducible quality, performance, and browser checks.
