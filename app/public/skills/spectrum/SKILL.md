---
name: spectrum
description: Convert audio to spectrogram PNGs and PNG, JPEG, or WebP images to 24-bit WAV with the Spectrum web app. Use for sound-to-image conversion, phase-preserving round trips, playback and seeking, audio refinement, or PNG verification.
license: GPL-3.0-only
---

# Spectrum

Open [Spectrum](https://atools.shao.fun/) in a browser with JavaScript, WebAssembly, local file selection, and downloads. It processes files on the device and handles one file at a time.

- Choose **Open file** or drop the supplied file onto the page. Browser automation can set the file on the native `input[type=file]`. **Try demo** synthesizes *Ode to Joy* on the device for playback, WAV export, and spectrogram conversion.
- Wait for the project title and the relevant save button to become available. A failed or cancelled replacement can leave the previous result visible. Confirm the active project before saving.
- The labels below are in English. Use their equivalents when the interface is localized.

## Convert audio to PNG

The default **Compact** mode makes a smaller PNG. Choose **Preserve phase** for the closest reconstruction. Change settings first, then select **Apply** and wait for the result to update. For **Preserve phase**, confirm **PNG with phase** is shown before saving. **Discard** restores the applied settings.

In **PNG settings**, open **Advanced** for the sample rate, FFT window, and trim range in seconds. Leave **End** blank to use the rest of the input. **Compact** also exposes bit depth and bandwidth. Select **Save PNG** after applying the requested settings.

Keep the exported PNG for a phase-preserving round trip. Image edits can damage phase or remove metadata. Keep the generated filename suffix as a fallback for reading parameters. The visible short ID identifies the export.

## Convert an image to audio

Open a PNG, JPEG, or WebP. Spectrum can also interpret ordinary images as spectrograms. Pay attention to any notices about inferred parameters or damaged phase.

To author a new spectrogram from a description, use the [Spectrum Image skill](https://atools.shao.fun/skills/spectrum-image/SKILL.md).

- **Play** previews the reconstruction. Click, tap, drag, or use the arrow keys on **Playback position** to seek. **Pause** stops playback at the current position.
- Select **Save WAV** once and wait for the download. Spectrum reconstructs the audio on demand and saves mono 24-bit PCM. Capture the download before clicking in automation so the browser can deliver the file to the requested location.
- For a higher-quality reconstruction when phase is missing or incomplete, select **Refine audio** when available. It is next to **Save WAV** for image inputs and under **Quality** for audio inputs. Wait for **Audio refined** before playing or saving the new result.

## Verify and finish

For audio inputs, open **Quality** and choose **Verify PNG** to check the current export. **PNG intact** means the original PNG retained the encoded spectrum and metadata. The table compares reconstructed audio for the original PNG and supported edits such as JPEG conversion or downscaling. Round trips reconstruct mono audio and can differ from the original recording.

Audio inputs include WAV, MP3, FLAC, Ogg Vorbis, Opus, AMR, AAC, and M4A with AAC or ALAC. Open MP4, MOV, WebM, or MKV directly to convert the primary audio track. Containers read by byte range can be up to 1 GiB. Other files, including ALAC files decoded in software, are capped at 64 MiB. Images must also fit within 24 megapixels and 65,535 pixels per side. Check conversion notices for automatic sample-rate or duration changes. **Cancel** stops the current operation, and **Clear** closes the current project.

For PNG metadata and recovery details, see the [Spectrum format specification](https://github.com/HK-SHAO/atools/blob/main/docs/format-spec.md).
