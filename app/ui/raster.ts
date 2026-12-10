import type { Pixels } from "../lib/arrays";
import { RAMP } from "../lib/palette";
import type { Spectrum } from "../lib/spectrum";

export interface Raster {
  width: number;
  height: number;
  data: Pixels;
}

const MAX_SHEET_WIDTH = 2400;

export function buildSheet(spec: Spectrum, rows: number): Raster {
  const { levels, meta: { bins, frames } } = spec;
  const width = Math.max(1, Math.min(frames, MAX_SHEET_WIDTH));
  const height = Math.max(1, Math.min(rows, bins));
  const data = new Uint8ClampedArray(width * height * 4) as Pixels;
  const ends = Uint16Array.from({ length: height }, (_, y) =>
    bins - Math.round(bins * (1 - (y + 1) / height)),
  );
  const peaks = new Uint8Array(height);
  const scale = frames / width;

  for (let x = 0; x < width; x++) {
    peaks.fill(0);
    const from = Math.floor(x * scale);
    const to = x === width - 1 ? frames : Math.floor((x + 1) * scale);
    for (let frame = from; frame < to; frame++) {
      const start = frame * bins;
      if (height === bins) {
        for (let b = 0; b < bins; b++) {
          const value = levels[start + b]!;
          if (value > peaks[b]!) peaks[b] = value;
        }
      } else {
        let b = 0;
        for (let y = 0; y < height; y++) {
          const end = ends[y]!;
          let peak = peaks[y]!;
          for (; b < end; b++) {
            const value = levels[start + b]!;
            if (value > peak) peak = value;
          }
          peaks[y] = peak;
        }
      }
    }

    for (let y = 0; y < height; y++) {
      const p = ((height - 1 - y) * width + x) * 4;
      const c = peaks[y]! * 3;
      data[p] = RAMP[c]!;
      data[p + 1] = RAMP[c + 1]!;
      data[p + 2] = RAMP[c + 2]!;
      data[p + 3] = 255;
    }
  }

  return { width, height, data };
}
