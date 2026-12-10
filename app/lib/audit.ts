import type { Samples } from "./arrays.ts";
import { downloadName } from "./container.ts";
import { imageToSpectrum } from "./image.ts";
import { compare, spectralDistance } from "./metric.ts";
import { Aborted, synthesise, type Meta, type Spectrum } from "./spectrum.ts";

export type LossKind = "original" | "lossy" | "half";

export interface LossRow {
  kind: LossKind;
  snr: number | null;
  corr: number | null;
  lsd: number;
  identical: boolean;
}

function equal(a?: Uint8Array | Uint16Array | null, b?: Uint8Array | Uint16Array | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function sameSpectrum(a: Spectrum, b: Spectrum): boolean {
  const keys = Object.keys(a.meta) as (keyof Meta)[];
  return keys.length === Object.keys(b.meta).length &&
    keys.every(key => a.meta[key] === b.meta[key]) &&
    (a.phaseWeak ?? false) === (b.phaseWeak ?? false) &&
    equal(a.levels, b.levels) &&
    equal(a.phaseCos, b.phaseCos) &&
    equal(a.phaseSin, b.phaseSin) &&
    equal(a.phaseW, b.phaseW) &&
    equal(a.phaseCues, b.phaseCues) &&
    equal(a.precision?.low, b.precision?.low) &&
    equal(a.precision?.angle, b.precision?.angle) &&
    equal(a.precision?.valid, b.precision?.valid);
}

async function recode(blob: Blob, mode: "jpeg" | "half"): Promise<Blob | null> {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
  let canvas: OffscreenCanvas | undefined;
  try {
    try {
      const scale = mode === "half" ? 0.5 : 1;
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not create a canvas");
      ctx.drawImage(bitmap, 0, 0, w, h);
    } finally {
      bitmap.close();
    }
    const type = mode === "jpeg" ? "image/jpeg" : "image/png";
    const output = await canvas.convertToBlob({ type, quality: mode === "jpeg" ? 0.72 : undefined });
    return output.type === type ? output : null;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

export async function evaluateRow(
  ref: Samples,
  spec: Spectrum,
  back: Spectrum,
  reuse: Samples | null,
  alive?: () => boolean,
  report?: (p: number) => void,
): Promise<Omit<LossRow, "kind">> {
  const identical = sameSpectrum(spec, back);
  const y = identical && reuse ? reuse : await synthesise(back, alive, report);
  if (alive && !alive()) throw new Aborted();
  const m = spec.meta.exact ? compare(ref, y, !identical) : null;
  const lsd = m?.lsd ?? spectralDistance(ref, y).lsd;
  return {
    snr: m ? Math.round(m.snr * 10) / 10 : null,
    corr: m ? Math.round(m.corr * 1000) / 1000 : null,
    lsd: Math.round(lsd * 10) / 10,
    identical,
  };
}

async function one(
  kind: LossKind,
  ref: Samples,
  spec: Spectrum,
  blob: Blob,
  fileName: string,
  reuse: Samples | null,
  alive?: () => boolean,
  report?: (p: number) => void,
): Promise<LossRow> {
  const back = (await imageToSpectrum(blob, fileName)).spec;
  if (alive && !alive()) throw new Aborted();
  const row = await evaluateRow(ref, spec, back, reuse, alive, report);
  return { ...row, kind };
}

export async function audit(
  ref: Samples,
  spec: Spectrum,
  png: Blob,
  name: string,
  alive?: () => boolean,
  onProgress?: (p: number) => void,
  cached?: Samples | null,
): Promise<LossRow[]> {
  const own = downloadName(name, spec.meta);
  const canRecode =
    typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined";
  const cases: LossKind[] = canRecode ? ["original", "lossy", "half"] : ["original"];

  const out: LossRow[] = [];
  for (const [i, kind] of cases.entries()) {
    onProgress?.(i / cases.length);
    const blob = kind === "original" ? png : await recode(png, kind === "lossy" ? "jpeg" : "half").catch(() => null);
    if (alive && !alive()) throw new Aborted();
    if (!blob) continue;
    const fileName = kind === "lossy" ? own.replace(/\.png$/i, ".jpg") : own;
    out.push(
      await one(
        kind,
        ref,
        spec,
        blob,
        fileName,
        i === 0 ? (cached ?? null) : null,
        alive,
        p => onProgress?.((i + p) / cases.length),
      ),
    );
  }
  onProgress?.(1);
  return out;
}
