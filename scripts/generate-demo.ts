import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";

const sampleRate = 48_000;
const beat = 0.64;
const clip = new Float64Array(14 * sampleRate);

type Partial = readonly [multiple: number, level: number, decay: number];

const pluck: readonly Partial[] = [
  [1, 1, 0.31], [2, 0.34, 0.25], [3, 0.19, 0.19], [4, 0.11, 0.17],
  [5, 0.095, 0.14], [7, 0.047, 0.10], [9, 0.026, 0.077], [13, 0.018, 0.044],
];
const bass: readonly Partial[] = [[1, 1, 0.87], [2, 0.27, 0.62], [3, 0.11, 0.31], [5, 0.036, 0.20]];
const bell: readonly Partial[] = [[1, 1, 0.58], [2, 0.24, 0.26], [3.01, 0.15, 0.22], [5.12, 0.09, 0.13]];

const score = [
  { bass: 45, melody: [69, 72, 76, 79, 76, 72, 71, 76] },
  { bass: 41, melody: [69, 72, 77, 81, 79, 77, 76, 72] },
  { bass: 38, melody: [69, 74, 77, 81, 84, 81, 77, 74] },
  { bass: 43, melody: [67, 71, 74, 81, 79, 74, 76, 71] },
  { bass: 45, melody: [69, 72, 76, 83, 81, 76, 72, 69] },
] as const;

function note(at: number, midi: number, level: number, partials: readonly Partial[]): void {
  const first = Math.round(at * sampleRate);
  const frequency = 440 * 2 ** ((midi - 69) / 12);
  for (const [multiple, weight, decay] of partials) {
    const phase = 2 * Math.PI * frequency * multiple / sampleRate;
    const fade = Math.exp(-1 / (decay * sampleRate));
    const end = Math.min(clip.length - first, Math.ceil(decay * 8 * sampleRate));
    let volume = level * weight;
    for (let i = 0; i < end; i++) {
      const attack = Math.min(1, i / (0.014 * sampleRate));
      clip[first + i] = clip[first + i]! + Math.sin(i * phase) * volume * attack * attack;
      volume *= fade;
    }
  }
}

for (const [bar, phrase] of score.entries()) {
  const start = bar * 4 * beat;
  note(start, phrase.bass, 0.24, bass);
  note(start + 2.5 * beat, phrase.bass + 7, 0.14, bass);
  for (const [step, pitch] of phrase.melody.entries()) {
    const at = start + step * beat / 2;
    note(at, pitch, step % 4 === 0 ? 0.60 : 0.43, pluck);
    if (bar > 0 && step === 3) note(at + beat / 4, pitch + 12, 0.10, bell);
  }
}
note(20 * beat, 57, 0.33, bass);
note(20 * beat + 0.04, 76, 0.26, bell);
note(20 * beat + 0.09, 81, 0.21, bell);

let peak = 0;
for (let i = 0; i < clip.length; i++) {
  clip[i] = clip[i]! * Math.min(1, (clip.length - i - 1) / (0.28 * sampleRate));
  peak = Math.max(peak, Math.abs(clip[i]!));
}

const pcm = Buffer.allocUnsafe(clip.length * 2);
for (let i = 0; i < clip.length; i++) pcm.writeInt16LE(Math.round(26_000 * clip[i]! / peak), i * 2);

const output = process.argv[2] ?? new URL("../app/assets/demo.ogg", import.meta.url);
const result = spawnSync("ffmpeg", [
  "-hide_banner", "-loglevel", "error",
  "-f", "s16le", "-ar", String(sampleRate), "-ac", "1", "-i", "pipe:0",
  "-map_metadata", "-1", "-c:a", "libopus", "-b:a", "36k", "-vbr", "constrained", "-fflags", "+bitexact",
  "-f", "ogg", "pipe:1",
], { input: pcm, stdio: ["pipe", "pipe", "inherit"] });
if (result.error) throw result.error;
if (result.status !== 0) throw new Error("FFmpeg could not encode the demo");
await writeFile(output, result.stdout);
