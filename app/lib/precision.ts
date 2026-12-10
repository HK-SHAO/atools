const MIN_DB = -120;
const MAX_DB = 8;
const CODES = 65536;
const LAST = CODES - 1;
const SPAN_DB = MAX_DB - MIN_DB;
const POWER_FLOOR = 10 ** (MIN_DB / 10);

export interface Precision {
  low: Uint8Array<ArrayBuffer>;
  angle: Uint16Array<ArrayBuffer>;
  valid?: Uint8Array<ArrayBuffer>;
}

export function magnitudeCode(power: number): number {
  if (!(power >= POWER_FLOOR)) return 0;
  const db = 10 * Math.log10(power);
  return Math.min(LAST, 1 + Math.round((db - MIN_DB) * (LAST - 1) / SPAN_DB));
}

export const magnitudeDb = (code: number): number => MIN_DB + (code - 1) * SPAN_DB / (LAST - 1);

export const angleCode = (re: number, im: number): number =>
  Math.round(Math.atan2(im, re) * (CODES / (2 * Math.PI))) & LAST;

let decoder: { magnitude: Float64Array; cos: Float64Array; sin: Float64Array } | undefined;

export function precisionDecoder() {
  if (decoder) return decoder;
  const magnitude = new Float64Array(CODES);
  const cos = new Float64Array(CODES);
  const sin = new Float64Array(CODES);
  for (let code = 0; code < CODES; code++) {
    if (code) magnitude[code] = Math.exp(magnitudeDb(code) * (Math.LN10 / 20));
    const angle = code * ((2 * Math.PI) / CODES);
    cos[code] = Math.cos(angle);
    sin[code] = Math.sin(angle);
  }
  decoder = { magnitude, cos, sin };
  return decoder;
}
