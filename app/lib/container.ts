import type { Meta } from "./spectrum.ts";

export type Container = "png" | "jpeg" | "webp" | "?";

export type ReadMode = "exact" | "compact" | "degraded" | "foreign";

export function sniff(bytes: Uint8Array): Container {
  const tag = (at: number, s: string) =>
    s.split("").every((c, i) => bytes[at + i] === c.charCodeAt(0));
  if (bytes[0] === 0x89 && tag(1, "PNG")) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (tag(0, "RIFF") && tag(8, "WEBP")) return "webp";
  return "?";
}

export function downloadName(base: string, meta: Meta): string {
  const stem = base.replace(/\.[^.]+$/, "") || "spectrum";
  const ref = Math.round(meta.ref * 10);
  const metadata = meta.precision ? `_P16_R${ref}` : meta.exact ? "" : `_K${meta.bins}_R${ref}`;
  return `${stem}_SR${meta.sr}_N${meta.win}_H${meta.hop}_F${meta.frames}_L${meta.samples}_B${meta.bits}${metadata}_M2.png`;
}
