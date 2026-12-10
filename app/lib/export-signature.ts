export const MIN_SIGNATURE_WIDTH = 320;

export const SIGNATURE_INK = {
  background: 0,
  divider: 1,
  detail: 2,
  text: 3,
} as const;

const SITE = "atools.shao.fun";
const HASH_TEMPLATE = "0000 0000 0000 0000";
const GLYPH_HEIGHT = 7;

const GLYPHS: Record<string, readonly number[]> = {
  a: [0b00000, 0b01110, 0b00001, 0b01111, 0b10001, 0b10011, 0b01101],
  f: [0b00110, 0b01001, 0b01000, 0b11110, 0b01000, 0b01000, 0b01000],
  h: [0b10000, 0b10000, 0b10110, 0b11001, 0b10001, 0b10001, 0b10001],
  l: [0b110, 0b010, 0b010, 0b010, 0b010, 0b010, 0b011],
  n: [0b00000, 0b10110, 0b11001, 0b10001, 0b10001, 0b10001, 0b10001],
  o: [0b00000, 0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  s: [0b00000, 0b01111, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
  t: [0b01000, 0b01000, 0b11110, 0b01000, 0b01000, 0b01001, 0b00110],
  u: [0b00000, 0b10001, 0b10001, 0b10001, 0b10001, 0b10011, 0b01101],
  ".": [0b00, 0b00, 0b00, 0b00, 0b00, 0b00, 0b11],
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  C: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
  D: [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  F: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  0: [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
  1: [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  2: [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
  3: [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b10001, 0b01110],
  4: [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
  5: [0b11111, 0b10000, 0b10000, 0b11110, 0b00001, 0b10001, 0b01110],
  6: [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
  7: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
  8: [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
  9: [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
};

function glyphWidth(char: string): number {
  if (char === ".") return 2;
  return char === "l" || char === " " ? 3 : 5;
}

function runWidth(text: string): number {
  let width = text.length - 1;
  for (const char of text) width += glyphWidth(char);
  return width;
}

const SITE_WIDTH = runWidth(SITE);
const HASH_WIDTH = runWidth(HASH_TEMPLATE);

function layout(width: number) {
  const scale = signatureDividerRows(width);
  const inset = 8 * scale;
  const inline = width >= 2 * inset + (SITE_WIDTH + HASH_WIDTH + 12) * scale;
  return { scale, inset, inline, rows: (inline ? 16 : 26) * scale };
}

export const signatureDividerRows = (width: number): number =>
  Math.min(6, Math.max(2, Math.round(width / 360)));

export const signatureRows = (width: number): number => layout(width).rows;

export const signatureTicketOffset = (width: number): number => 4 * signatureDividerRows(width);

function paintRun(
  into: Uint8Array,
  text: string,
  from: number,
  y: number,
  scale: number,
  color: number,
): void {
  if (y < 0 || y >= GLYPH_HEIGHT * scale) return;
  const glyphRow = Math.floor(y / scale);
  let x = from;
  for (const char of text) {
    const width = glyphWidth(char);
    const mask = GLYPHS[char]?.[glyphRow] ?? 0;
    for (let col = 0; col < width; col++) {
      if (mask & (1 << (width - col - 1))) into.fill(color, x + col * scale, x + (col + 1) * scale);
    }
    x += (width + 1) * scale;
  }
}

export function makeExportSignature(width: number, id: string) {
  const { scale, inset, inline } = layout(width);
  const groups = id.slice(0, 16).toUpperCase().match(/.{4}/g) ?? [];
  const hash = groups.join(" ");
  const hashX = width - inset - HASH_WIDTH * scale;
  const textY = 7 * scale;
  const hashY = inline ? textY : textY + 10 * scale;
  return {
    row(y: number, into: Uint8Array): void {
      if (y < scale) {
        into.fill(SIGNATURE_INK.divider);
        return;
      }
      into.fill(SIGNATURE_INK.background);
      paintRun(into, SITE, inset, y - textY, scale, SIGNATURE_INK.text);
      paintRun(into, hash, hashX, y - hashY, scale, SIGNATURE_INK.detail);
    },
  };
}
