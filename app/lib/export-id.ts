import type { Bytes } from "./arrays.ts";
import type { Spectrum } from "./spectrum.ts";

const LITTLE_ENDIAN = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
const hexByte = (value: number): string => value.toString(16).padStart(2, "0");
const hexWord = (value: number): string => value.toString(16).padStart(8, "0");

function angleBytes(angle: Uint16Array<ArrayBuffer>): Bytes {
  if (LITTLE_ENDIAN) return new Uint8Array(angle.buffer, angle.byteOffset, angle.byteLength);
  const data = new Uint8Array(angle.byteLength);
  const view = new DataView(data.buffer);
  for (let i = 0; i < angle.length; i++) view.setUint16(i * 2, angle[i]!, true);
  return data;
}

function bytes(data: Uint8Array): Bytes {
  return data.buffer instanceof ArrayBuffer
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : Uint8Array.from(data);
}

function fnv64(parts: readonly Uint8Array[]): string {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      lo = (lo ^ part[i]!) >>> 0;
      const product = lo * 0x1b3;
      hi = (Math.imul(hi, 0x1b3) + Math.imul(lo, 0x100) + Math.floor(product / 0x100000000)) >>> 0;
      lo = product >>> 0;
    }
  }
  return hexWord(hi) + hexWord(lo);
}

export async function exportId(spec: Spectrum, meta: string): Promise<string> {
  const { levels, precision, phaseCues } = spec;
  const names = precision ? "levels,low,angles" : phaseCues ? "levels,cues" : "levels";
  const header = new TextEncoder().encode(`atools-spectrum-id-v1\n${meta}\n${names}\n`);
  const planes = [bytes(levels)];
  if (precision) planes.push(precision.low, angleBytes(precision.angle));
  else if (phaseCues) planes.push(phaseCues);

  const crypto = globalThis.crypto?.subtle;
  if (crypto) {
    try {
      const input = new Uint8Array(header.length + planes.length * 32);
      input.set(header);
      for (let i = 0; i < planes.length; i++) {
        const plane = await crypto.digest("SHA-256", planes[i]!);
        input.set(new Uint8Array(plane), header.length + i * 32);
      }
      const digest = await crypto.digest("SHA-256", input);
      return Array.from(new Uint8Array(digest), hexByte).join("");
    } catch {}
  }
  return fnv64([header, ...planes]);
}
