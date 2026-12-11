import { writeFile } from "node:fs/promises";
import { renderDemo } from "../app/lib/demo.ts";
import { loadDsp, warmKernel } from "../app/lib/dsp.ts";
import { spectrumToPng } from "../app/lib/image.ts";
import { VOICE } from "../app/lib/params.ts";
import { encode } from "../app/lib/spectrum.ts";
import { compileWasm } from "./moon.ts";

warmKernel(await loadDsp(compileWasm()));
const { pcm, sr } = renderDemo();
const spectrum = await encode(pcm, sr, { ...VOICE, mode: "exact", fineness: 3 });
const png = await spectrumToPng(spectrum);
const output = new URL("../app/public/skills/spectrum-image/assets/ode-to-joy.png", import.meta.url);
await writeFile(output, new Uint8Array(await png.arrayBuffer()));
