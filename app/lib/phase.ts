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
    glCells: 20_000_000,
  },
} as const;

export interface PhaseAnchor {
  cos: Uint8Array;
  sin: Uint8Array;
  w: Uint8Array;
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
