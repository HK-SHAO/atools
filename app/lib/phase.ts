export const TUNE = {
  momentum: 0.99,
  gamma: 0.25645,
  tol: [0.1, 1e-10],
  rtisiIters: 8,
  rtisiBudget: 5e7,
  anchorLambda: 0.85,
  deadZone: 0.1,
  fine: {
    rtisiIters: 16,
    rtisiBudget: 2e8,
    glIters: 8,
    cueGlIters: 4,
    glCells: 20_000_000,
  },
} as const;

export interface PhaseAnchor {
  cos: Uint8Array;
  sin: Uint8Array;
  w: Uint8Array;
}

const LEVELS_PER_DB = 255 / 96;

export function repairMagnitude(levels: Uint8Array, frames: number, bins: number): Uint8Array {
  if (frames < 3 || bins < 3 || levels.length !== frames * bins) return levels;
  const spike = Math.round(18 * LEVELS_PER_DB);
  const headroom = Math.round(6 * LEVELS_PER_DB);
  const peaks = new Uint8Array(frames);
  let repaired: Uint8Array | undefined;

  for (let f = 0, i = 0; f < frames; f++) {
    const interior = f > 0 && f + 1 < frames;
    let peak = 0;
    for (let b = 0; b < bins; b++, i++) {
      const code = levels[i]!;
      peak = Math.max(peak, code);
      if (!interior || b === 0 || b + 1 === bins || code <= spike) continue;
      const near = Math.max(levels[i - 1]!, levels[i + 1]!, levels[i - bins]!, levels[i + bins]!);
      if (code - near > spike) {
        repaired ??= levels.slice();
        repaired[i] = near + headroom;
      }
    }
    peaks[f] = peak;
  }

  const notch = Math.round(24 * LEVELS_PER_DB);
  const agreement = Math.round(8 * LEVELS_PER_DB);
  for (let f = 2; f + 2 < frames; f++) {
    const left = peaks[f - 1]!;
    const right = peaks[f + 1]!;
    const bottom = Math.min(left, right) - notch;
    if (peaks[f]! > bottom || Math.abs(left - right) > agreement) continue;
    if (Math.max(peaks[f - 2]!, peaks[f + 2]!) - Math.max(left, right) > agreement) continue;

    const start = f * bins;
    const end = start + bins;
    let bright = 0;
    let similar = 0;
    for (let i = start; i < end; i++) {
      const a = levels[i - bins]!;
      const b = levels[i + bins]!;
      if (Math.max(a, b) < bottom) continue;
      bright++;
      if (Math.abs(a - b) < agreement) similar++;
    }
    if (similar < 4 || similar * 2 < bright) continue;

    repaired ??= levels.slice();
    for (let i = start; i < end; i++)
      repaired[i] = Math.round((levels[i - bins]! + levels[i + bins]!) / 2);
  }
  return repaired ?? levels;
}

export function seedWithAnchor(phase: Float64Array, anchor: PhaseAnchor): void {
  const cells = Math.min(phase.length, anchor.w.length, anchor.cos.length, anchor.sin.length);
  for (let i = 0; i < cells; i++) {
    const weight = anchor.w[i]! * (0.9 / 255);
    if (weight < 0.05) continue;
    const r = anchor.cos[i]! - 127.5;
    const im = anchor.sin[i]! - 127.5;
    const length = Math.sqrt(r * r + im * im);
    if (length <= 127.5 * TUNE.deadZone) continue;
    const prior = phase[i]!;
    phase[i] = Math.atan2(
      Math.sin(prior) * (1 - weight) + (im / length) * weight,
      Math.cos(prior) * (1 - weight) + (r / length) * weight,
    );
  }
}
