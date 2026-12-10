import type { Bytes } from "./arrays.ts";
import { RAMP } from "./palette.ts";

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const MAX_SIDE = 65_535;
const MAX_CHUNKS = 65_536;
export const MAX_IMAGE_PIXELS = 24_000_000;
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const MAX_META_BYTES = 1024;
const MAX_PHASE_SEAL_BYTES = 1024;
const MAX_CUE_BYTES = 512 * 1024;
const INFLATE_CHUNK_BYTES = 16 * 1024;

let crcCache: Uint32Array | null = null;

function crcTable(): Uint32Array {
  if (crcCache) return crcCache;
  const t = new Uint32Array(4 * 256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  for (let i = 256; i < t.length; i++) {
    const c = t[i - 256]!;
    t[i] = t[c & 0xff]! ^ (c >>> 8);
  }
  crcCache = t;
  return t;
}

export function crc32(bytes: Uint8Array, from: number, to: number, initial = 0): number {
  const t = crcTable();
  let c = initial ^ 0xffffffff;
  let i = from;
  for (; i + 4 <= to; i += 4) {
    c ^= bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24);
    c = t[768 + (c & 0xff)]! ^ t[512 + ((c >>> 8) & 0xff)]! ^
      t[256 + ((c >>> 16) & 0xff)]! ^ t[c >>> 24]!;
  }
  for (; i < to; i++) c = t[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const latin1 = (s: string): Bytes => Uint8Array.from(s, c => c.charCodeAt(0) & 0xff);
const ascii = (b: Uint8Array): string => String.fromCharCode(...b);
const KEY = latin1("spectrum\0");
const PHASE_SEAL_KEY = latin1("spectrum-crc\0");
const ID_KEY = latin1("spectrum-id\0");
const validId = (id: string): boolean => /^(?:[0-9a-f]{16}|[0-9a-f]{64})$/.test(id);

const textPayload = (meta: string, key = KEY): Uint8Array => {
  const body = latin1(meta);
  const out = new Uint8Array(key.length + body.length);
  out.set(key);
  out.set(body, key.length);
  return out;
};

export function phaseSeal(width: number, height: number) {
  const tileWidth = Math.max(32, Math.ceil(width / 16));
  const tileHeight = Math.max(32, Math.ceil(height / 8));
  const columns = Math.ceil(width / tileWidth);
  const sums = new Uint32Array(columns * Math.ceil(height / tileHeight));

  return {
    tile: (x: number, y: number): number =>
      Math.floor(y / tileHeight) * columns + Math.floor(x / tileWidth),
    feed(y: number, pixels: Uint8Array, offset: number): void {
      const first = Math.floor(y / tileHeight) * columns;
      for (let col = 0; col < columns; col++) {
        const from = offset + col * tileWidth * 6;
        const to = offset + Math.min(width, (col + 1) * tileWidth) * 6;
        const i = first + col;
        sums[i] = crc32(pixels, from, to, sums[i]!);
      }
    },
    text: () => Array.from(sums, value => value.toString(16).padStart(8, "0")).join(""),
    match(text: string): Uint8Array {
      const matches = new Uint8Array(sums.length);
      if (text.length !== sums.length * 8 || !/^[\da-f]+$/i.test(text)) return matches;
      for (let i = 0; i < sums.length; i++)
        matches[i] = Number.parseInt(text.slice(i * 8, (i + 1) * 8), 16) === sums[i] ? 1 : 0;
      return matches;
    },
  };
}

function ihdr(width: number, height: number, depth: number, colorType: number): Uint8Array {
  const out = new Uint8Array(13);
  const view = new DataView(out.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  out[8] = depth;
  out[9] = colorType;
  return out;
}

function assemble(pieces: Uint8Array[]): Bytes {
  let size = 0;
  for (const p of pieces) size += p.length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of pieces) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export const isPng = (b: Uint8Array): boolean => SIGNATURE.every((v, i) => b[i] === v);

export function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 33 || !isPng(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || ascii(bytes.subarray(12, 16)) !== "IHDR") return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

const rowBytesOf = (width: number, depth: number): number => Math.ceil((width * depth) / 8);

function chunk(type: string, data: Uint8Array): Bytes {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(latin1(type), 4);
  out.set(data, 8);
  new DataView(out.buffer).setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

export function readMeta(png: Uint8Array): string | null {
  return inspectPng(png)?.meta ?? null;
}

export async function zlib(data: Bytes): Promise<Bytes> {
  const stream = new ReadableStream<Bytes>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  }).pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function indexedPng(
  indices: Uint8Array | ((y: number, row: Bytes) => void),
  width: number,
  height: number,
  depth: number,
  palette: Uint8Array,
  meta: string,
  cues?: Bytes,
  id?: string,
): Promise<Bytes> {
  const rowBytes = rowBytesOf(width, depth);
  const mask = (1 << depth) - 1;
  const raw = new Uint8Array((rowBytes + 1) * height);
  const scratch = typeof indices === "function" && depth !== 8 ? new Uint8Array(width) : null;

  for (let y = 0; y < height; y++) {
    let at = y * (rowBytes + 1) + 1;
    let values: Uint8Array;
    if (typeof indices === "function") {
      const row = scratch ?? raw.subarray(at, at + width);
      indices(y, row);
      if (!scratch) continue;
      values = row;
    } else {
      values = indices.subarray(y * width, (y + 1) * width);
    }
    if (depth === 8) {
      raw.set(values, at);
      continue;
    }
    let acc = 0;
    let bits = 0;
    for (let x = 0; x < width; x++) {
      acc = (acc << depth) | (values[x]! & mask);
      bits += depth;
      while (bits >= 8) {
        bits -= 8;
        raw[at++] = (acc >>> bits) & 0xff;
      }
    }
    if (bits > 0) raw[at++] = (acc << (8 - bits)) & 0xff;
  }

  const deflated = await zlib(raw);
  return assemble([
    Uint8Array.from(SIGNATURE),
    chunk("IHDR", ihdr(width, height, depth, 3)),
    chunk("PLTE", palette),
    chunk("tEXt", textPayload(meta)),
    ...(id && validId(id) ? [chunk("tEXt", textPayload(id, ID_KEY))] : []),
    ...(cues && cues.length <= MAX_CUE_BYTES ? [chunk("spHC", cues)] : []),
    chunk("IDAT", deflated),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

export async function rgbaPng(pixels: Uint8ClampedArray, width: number, height: number, meta: string): Promise<Bytes> {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return assemble([
    Uint8Array.from(SIGNATURE),
    chunk("IHDR", ihdr(width, height, 8, 6)),
    chunk("tEXt", textPayload(meta)),
    chunk("IDAT", await zlib(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

export async function rgb16Png(
  width: number,
  height: number,
  meta: string,
  row: (y: number, data: Bytes) => void,
  phaseText?: () => string,
  id?: string,
): Promise<Blob> {
  const stride = width * 6;
  const scanline = stride + 1;
  const batch = Math.max(1, Math.floor(256 * 1024 / scanline));
  let y = 0;
  const rows = new ReadableStream<Bytes>({
    pull(controller) {
      const count = Math.min(batch, height - y);
      const raw = new Uint8Array(scanline * count);
      for (let i = 0; i < count; i++) {
        const at = i * scanline;
        const pixels = raw.subarray(at + 1, at + scanline);
        row(y++, pixels);
        raw[at] = 1;
        for (let x = stride - 1; x >= 6; x--) pixels[x] = pixels[x]! - pixels[x - 6]!;
      }
      controller.enqueue(raw);
      if (y === height) controller.close();
    },
  });
  const pieces = [
    Uint8Array.from(SIGNATURE),
    chunk("IHDR", ihdr(width, height, 16, 2)),
    chunk("tEXt", textPayload(meta)),
    ...(id && validId(id) ? [chunk("tEXt", textPayload(id, ID_KEY))] : []),
  ];
  const reader = rows.pipeThrough(new CompressionStream("deflate")).getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      pieces.push(chunk("IDAT", next.value));
    }
  } finally {
    reader.releaseLock();
  }
  if (phaseText) pieces.push(chunk("tEXt", textPayload(phaseText(), PHASE_SEAL_KEY)));
  pieces.push(chunk("IEND", new Uint8Array(0)));
  return new Blob(pieces, { type: "image/png" });
}

export interface PngInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
  plte: Uint8Array | null;
  transparency: boolean;
  meta: string | null;
  phaseCrc: string | null;
  id: string | null;
  cues: Uint8Array | null;
  idat: Uint8Array[];
}

export const validSize = (width: number, height: number): boolean =>
  width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_IMAGE_PIXELS;

const validCrc = (bytes: Uint8Array, view: DataView, at: number, len: number): boolean =>
  view.getUint32(at + 8 + len) === crc32(bytes, at + 4, at + 8 + len);

function validDepth(color: number, depth: number): boolean {
  if (color === 0) return depth === 1 || depth === 2 || depth === 4 || depth === 8 || depth === 16;
  if (color === 3) return depth === 1 || depth === 2 || depth === 4 || depth === 8;
  return (color === 2 || color === 4 || color === 6) && (depth === 8 || depth === 16);
}

export function inspectPng(bytes: Uint8Array): PngInfo | null {
  if (!isPng(bytes) || bytes.length > MAX_IMAGE_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let info: PngInfo | null = null;
  let idatEnded = false;
  let hasMeta = false;
  let hasCues = false;
  let hasId = false;
  for (let count = 0; count < MAX_CHUNKS && at + 12 <= bytes.length; count++) {
    const len = view.getUint32(at);
    if (at + 12 + len > bytes.length) return null;
    const type = ascii(bytes.subarray(at + 4, at + 8));
    if (!/^[A-Za-z]{4}$/.test(type) || (!info && (type !== "IHDR" || len !== 13))) return null;
    const metaChunk = type === "tEXt" && len >= KEY.length &&
      KEY.every((byte, i) => bytes[at + 8 + i] === byte);
    const phaseSealChunk = type === "tEXt" && len >= PHASE_SEAL_KEY.length &&
      PHASE_SEAL_KEY.every((byte, i) => bytes[at + 8 + i] === byte);
    const idChunk = type === "tEXt" && len >= ID_KEY.length &&
      ID_KEY.every((byte, i) => bytes[at + 8 + i] === byte);
    const crcOk = validCrc(bytes, view, at, len);
    if (!crcOk && type !== "spHC" && !metaChunk && !phaseSealChunk && !idChunk) return null;
    if (type === "IHDR") {
      if (info) return null;
      const width = view.getUint32(at + 8);
      const height = view.getUint32(at + 12);
      if (!validSize(width, height)) return null;
      const bitDepth = bytes[at + 16]!;
      const colorType = bytes[at + 17]!;
      if (!validDepth(colorType, bitDepth)) return null;
      if (bytes[at + 18] !== 0 || bytes[at + 19] !== 0 || bytes[at + 20]! > 1) return null;
      info = {
        width,
        height,
        bitDepth,
        colorType,
        interlace: bytes[at + 20]!,
        plte: null,
        transparency: false,
        meta: null,
        phaseCrc: null,
        id: null,
        cues: null,
        idat: [],
      };
    } else if (type === "PLTE" && info) {
      if (info.plte || info.idat.length || info.transparency || len < 3 || len > 768 || len % 3 !== 0) return null;
      if (info.colorType === 0 || info.colorType === 4) return null;
      if (info.colorType === 3 && len / 3 > 1 << info.bitDepth) return null;
      info.plte = bytes.subarray(at + 8, at + 8 + len);
    } else if (type === "IDAT" && info) {
      if (idatEnded || (info.colorType === 3 && !info.plte)) return null;
      info.idat.push(bytes.subarray(at + 8, at + 8 + len));
    } else if (type === "IEND") {
      return info && len === 0 && info.idat.length ? info : null;
    } else if (info) {
      if (type.charCodeAt(0) < 97) return null;
      if (type === "tRNS") {
        if (info.transparency || info.idat.length || len === 0) return null;
        const { colorType, plte } = info;
        if (colorType === 3 ? !plte || len > plte.length / 3 :
          len !== (colorType === 0 ? 2 : colorType === 2 ? 6 : 0)) return null;
        info.transparency = true;
      } else if (metaChunk) {
        const text = crcOk && len <= KEY.length + MAX_META_BYTES
          ? ascii(bytes.subarray(at + 8 + KEY.length, at + 8 + len)) : null;
        if (!hasMeta) info.meta = text;
        else if (text !== info.meta) info.meta = null;
        hasMeta = true;
      } else if (phaseSealChunk) {
        const start = at + 8 + PHASE_SEAL_KEY.length;
        const end = at + 8 + len;
        const phaseText = crcOk && end - start <= MAX_PHASE_SEAL_BYTES ? ascii(bytes.subarray(start, end)) : "";
        info.phaseCrc = info.phaseCrc === null || info.phaseCrc === phaseText ? phaseText : "";
      } else if (idChunk) {
        const text = crcOk && len <= ID_KEY.length + 64 ? ascii(bytes.subarray(at + 8 + ID_KEY.length, at + 8 + len)) : "";
        if (!hasId) info.id = validId(text) ? text : null;
        else if (text !== info.id) info.id = null;
        hasId = true;
      } else if (type === "spHC") {
        info.cues = crcOk && !hasCues && len > 0 && len <= MAX_CUE_BYTES
          ? bytes.subarray(at + 8, at + 8 + len) : null;
        hasCues = true;
      }
      if (info.idat.length) idatEnded = true;
    }
    at += 12 + len;
  }
  return null;
}

export async function inflate(idat: Uint8Array[], expected: number): Promise<Bytes | null> {
  if (typeof DecompressionStream === "undefined") return null;
  const inputChunk = Math.min(INFLATE_CHUNK_BYTES, Math.max(1024, expected));
  let index = 0;
  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      while (index < idat.length && offset === idat[index]!.length) {
        index++;
        offset = 0;
      }
      const bytes = idat[index];
      if (!bytes) {
        controller.close();
        return;
      }
      const end = Math.min(bytes.length, offset + inputChunk);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
  const reader = stream.pipeThrough(new DecompressionStream("deflate")).getReader();
  let raw: Bytes | null = null;
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > expected) {
        await reader.cancel();
        return null;
      }
      raw ??= new Uint8Array(expected);
      raw.set(value, size);
      size += value.length;
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  } finally {
    reader.releaseLock();
  }
  return size === expected ? raw ?? new Uint8Array(0) : null;
}

function unfilter(raw: Bytes, width: number, height: number, bpp: number): Bytes | null {
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) return null;
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)]!;
    if (ft > 4) return null;
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    if (ft === 0) {
      raw.copyWithin(dst, src, src + stride);
      continue;
    }
    if (ft === 1) {
      raw.copyWithin(dst, src, src + bpp);
      for (let i = bpp; i < stride; i++) raw[dst + i] = raw[src + i]! + raw[dst + i - bpp]!;
      continue;
    }
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i]!;
      const a = i >= bpp ? raw[dst + i - bpp]! : 0;
      const b = y > 0 ? raw[dst + i - stride]! : 0;
      const c = y > 0 && i >= bpp ? raw[dst + i - bpp - stride]! : 0;
      let v: number;
      if (ft === 2) v = x + b;
      else if (ft === 3) v = x + ((a + b) >> 1);
      else {
        const p = (a + b - c) | 0;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      raw[dst + i] = v & 0xff;
    }
  }
  return raw.subarray(0, height * stride);
}

export async function readRgbaPng(input: Uint8Array | PngInfo): Promise<Uint8ClampedArray<ArrayBuffer> | null> {
  const info = input instanceof Uint8Array ? inspectPng(input) : input;
  if (!info || info.colorType !== 6 || info.bitDepth !== 8 || info.interlace !== 0) return null;
  const { width, height } = info;
  const raw = await inflate(info.idat, (width * 4 + 1) * height);
  if (raw === null) return null;
  const flat = unfilter(raw, width, height, 4);
  return flat && new Uint8ClampedArray(flat.buffer, flat.byteOffset, flat.byteLength);
}

export async function readRgb16(info: PngInfo): Promise<Bytes | null> {
  if (info.colorType !== 2 || info.bitDepth !== 16 || info.interlace !== 0 || info.transparency) return null;
  const { width, height } = info;
  const raw = await inflate(info.idat, (width * 6 + 1) * height);
  return raw && unfilter(raw, width, height, 6);
}

interface IndexedRamp {
  width: number;
  height: number;
  levels: Uint8Array;
}

export async function readIndexedRamp(input: Uint8Array | PngInfo): Promise<IndexedRamp | null> {
  const info = input instanceof Uint8Array ? inspectPng(input) : input;
  if (!info || info.colorType !== 3 || info.interlace !== 0 || info.transparency) return null;
  const plte = info.plte;
  if (!plte) return null;
  const count = plte.length / 3;
  const steps = count - 1;
  if (steps < 1) return null;
  for (let q = 0; q < count; q++) {
    const level = Math.round((Math.min(q, steps) * 255) / steps);
    if (plte[q * 3] !== RAMP[level * 3]) return null;
    if (plte[q * 3 + 1] !== level) return null;
    if (plte[q * 3 + 2] !== RAMP[level * 3 + 2]) return null;
  }
  const { width, height } = info;
  const depth = info.bitDepth;
  const rowBytes = rowBytesOf(width, depth);
  const raw = await inflate(info.idat, (rowBytes + 1) * height);
  if (!raw) return null;
  const flat = unfilter(raw, rowBytes, height, 1);
  if (!flat) return null;

  if (depth === 8 && steps === 255) return { width, height, levels: flat };
  const levels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const rowAt = y * rowBytes;
    let acc = 0;
    let bits = 0;
    let k = 0;
    for (let x = 0; x < width; x++) {
      while (bits < depth) {
        acc = (acc << 8) | flat[rowAt + k++]!;
        bits += 8;
      }
      const idx = (acc >>> (bits - depth)) & ((1 << depth) - 1);
      bits -= depth;
      acc &= (1 << bits) - 1;
      if (idx > steps) return null;
      levels[y * width + x] = Math.round((idx * 255) / steps);
    }
  }
  return { width, height, levels };
}
