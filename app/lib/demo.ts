import type { Decoded } from "./audio";

const sr = 48_000;
const beat = 0.47;

const opening = [[83, 83, 84, 86], [86, 84, 83, 81], [79, 79, 81, 83]] as const;
const cadence = [[81, 1.5], [79, 0.5], [79, 2]] as const;
const melody = [
  ...opening, [[83, 1.5], [81, 0.5], [81, 2]],
  ...opening, cadence,
  [81, 81, 83, 79], [81, [83, 0.5], [84, 0.5], 83, 79],
  [81, [83, 0.5], [84, 0.5], 83, 81], [79, 81, [74, 2]],
  ...opening, cadence,
] as const;

const tonic = [55, 62, 67] as const;
const dominant = [50, 57, 66] as const;
const subdominant = [60, 64, 67] as const;
const relativeMinor = [52, 59, 67] as const;
const accompaniment = [
  tonic, dominant, tonic, dominant, tonic, dominant, subdominant, tonic,
  dominant, tonic, relativeMinor, dominant, tonic, dominant, subdominant, tonic,
] as const;

const modes = [[1, 1], [1.0011, 0.17], [2.03, 0.09], [6.23, 0.27], [17.3, 0.08]] as const;
const attackFrames = Math.round(0.0025 * sr);
const releaseFrames = Math.round(0.024 * sr);
const pluckFrames = Math.round(0.002 * sr);
const decayLengths = 7;

const frequencyOf = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);
const decayOf = (frequency: number) => 0.61 * (440 / frequency) ** 0.17;
const envelope = (index: number, length: number) => {
  const edge = Math.min(1, index / attackFrames, (length - index - 1) / releaseFrames);
  return edge * edge * (3 - 2 * edge);
};

function frameAt(position: number): number {
  const slowdown = 0.014 * Math.max(0, position - 60) ** 2;
  return Math.round((position * beat + slowdown) * sr);
}

interface Strike {
  frame: number;
  level: number;
}

function schedule(): Map<number, Strike[]> {
  const score = new Map<number, Strike[]>();
  const strike = (pitch: number, position: number, level: number) => {
    const note = { frame: frameAt(position), level };
    const notes = score.get(pitch);
    if (notes) notes.push(note);
    else score.set(pitch, [note]);
  };
  for (const [bar, phrase] of melody.entries()) {
    let position = bar * 4;
    const intensity = bar < 4 ? 0.75 : bar < 8 ? 0.82 : bar < 12 ? 0.69 : 0.88;
    for (const note of phrase) {
      const [pitch, length] = typeof note === "number" ? [note, 1] : note;
      const accent = position % 4 === 0 ? 1 : length < 1 ? 0.85 : 0.93;
      strike(pitch, position, intensity * accent);
      position += length;
    }
    const [bass, middle, high] = accompaniment[bar]!;
    strike(bass, bar * 4 + 0.048, 0.21);
    strike(middle, bar * 4 + 0.57, 0.13);
    strike(high, bar * 4 + 1.55, 0.13);
    strike(middle, bar * 4 + 2.58, 0.13);
  }
  return score;
}

function renderTine(fundamental: Float64Array, overtones: Float64Array, frequency: number, decay: number, length: number) {
  fundamental.fill(0, 0, length);
  overtones.fill(0, 0, length);
  for (const [ratio, gain] of modes) {
    const hz = frequency * ratio;
    if (hz >= sr / 2) continue;
    const modeDecay = decay / Math.max(1, ratio ** 0.85);
    const radius = Math.exp(-1 / (modeDecay * sr));
    const angle = 2 * Math.PI * hz / sr;
    const coefficient = 2 * radius * Math.cos(angle);
    const damping = radius * radius;
    const amplitude = gain / Math.sqrt(1 + (hz / 9200) ** 6);
    const end = Math.min(length, Math.ceil(modeDecay * decayLengths * sr));
    const waveform = ratio > 2 ? overtones : fundamental;
    let previous = -amplitude * Math.sin(angle) / radius;
    let current = 0;
    for (let i = 0; i < end; i++) {
      waveform[i] = waveform[i]! + current;
      const next = coefficient * current - damping * previous;
      previous = current;
      current = next;
    }
  }
}

function mixStrike(
  track: Float64Array,
  fundamental: Float64Array,
  overtones: Float64Array,
  pitch: number,
  { frame, level }: Strike,
  length: number,
) {
  const brilliance = level * (0.62 + level * 0.45);
  const attackEnd = Math.min(length, attackFrames);
  const releaseStart = Math.max(attackEnd, length - releaseFrames);
  for (let i = 0; i < attackEnd; i++) {
    const sample = fundamental[i]! * level + overtones[i]! * brilliance;
    track[frame + i] = track[frame + i]! + sample * envelope(i, length);
  }
  for (let i = attackEnd; i < releaseStart; i++) {
    const sample = fundamental[i]! * level + overtones[i]! * brilliance;
    track[frame + i] = track[frame + i]! + sample;
  }
  for (let i = releaseStart; i < length; i++) {
    const sample = fundamental[i]! * level + overtones[i]! * brilliance;
    track[frame + i] = track[frame + i]! + sample * envelope(i, length);
  }

  let noise = frame ^ Math.imul(pitch, 0x85ebca6b);
  let pluck = 0;
  for (let i = 0; i < Math.min(length, pluckFrames); i++) {
    noise = (Math.imul(noise, 1664525) + 1013904223) >>> 0;
    pluck += 0.4 * (noise / 0x80000000 - 1 - pluck);
    const sample = 0.03 * level * pluck * (1 - i / pluckFrames) ** 2;
    track[frame + i] = track[frame + i]! + sample * envelope(i, length);
  }
}

export function renderDemo(): Decoded {
  const frames = frameAt(melody.length * 4) + 2 * sr;
  const score = schedule();
  const capacity = Math.ceil(decayOf(frequencyOf(Math.min(...score.keys()))) * decayLengths * sr);
  const fundamental = new Float64Array(capacity);
  const overtones = new Float64Array(capacity);

  const near = Math.round(0.0113 * sr);
  const middle = Math.round(0.0237 * sr);
  const far = Math.round(0.0392 * sr);
  const mix = new Float64Array(frames + far);
  const track = mix.subarray(far);

  for (const [pitch, strikes] of score) {
    const frequency = frequencyOf(pitch);
    const decay = decayOf(frequency);
    const ringFrames = Math.ceil(decay * decayLengths * sr);
    const lengths = strikes.map(({ frame }, i) => Math.min((strikes[i + 1]?.frame ?? frames) - frame, ringFrames));
    renderTine(fundamental, overtones, frequency, decay, Math.max(...lengths));
    for (const [index, strike] of strikes.entries()) mixStrike(track, fundamental, overtones, pitch, strike, lengths[index]!);
  }

  let peak = 0;
  for (let i = mix.length - 1; i >= far; i--) {
    const room = mix[i]! + 0.045 * mix[i - near]! + 0.032 * mix[i - middle]! + 0.019 * mix[i - far]!;
    const sample = room * Math.min(1, (mix.length - i - 1) / (0.18 * sr));
    mix[i] = sample;
    peak = Math.max(peak, Math.abs(sample));
  }

  if (!(peak > 0) || !Number.isFinite(peak)) throw new Error("Invalid music-box render");
  const scale = 0.8 / peak;
  const pcm = new Float32Array(frames);
  for (let i = 0; i < frames; i++) pcm[i] = track[i]! * scale;
  return { pcm, sr };
}
