import { writeFile } from "node:fs/promises";
import { renderDemo } from "../app/lib/demo.ts";
import { loadDsp, warmKernel } from "../app/lib/dsp.ts";
import { metaToText, spectrumToPng } from "../app/lib/image.ts";
import { RAMP } from "../app/lib/palette.ts";
import { VOICE } from "../app/lib/params.ts";
import { indexedPng } from "../app/lib/png.ts";
import { encode } from "../app/lib/spectrum.ts";
import { compileWasm } from "./moon.ts";

warmKernel(await loadDsp(compileWasm()));
const { pcm, sr } = renderDemo();
const settings = { ...VOICE, fineness: 3 } as const;
const spectrum = await encode(pcm, sr, { ...settings, mode: "exact" });
const png = await spectrumToPng(spectrum);
const output = new URL("../app/public/skills/spectrum-image/assets/", import.meta.url);
await writeFile(new URL("ode-to-joy.png", output), new Uint8Array(await png.arrayBuffer()));

const { meta, levels } = await encode(pcm, sr, settings);
const { frames, bins, bits } = meta;
const data = await indexedPng((y, row) => {
  const bin = bins - 1 - y;
  for (let x = 0; x < frames; x++) row[x] = levels[x * bins + bin]!;
}, frames, bins, bits, RAMP, metaToText(meta));
await writeFile(new URL("ode-to-joy-data.png", output), data);
