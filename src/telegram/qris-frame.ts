import { deflateSync, inflateSync } from "node:zlib";

/* A branded frame around the payment gateway's QRIS image, drawn without any image library:
   PNG in, PNG out. The QR itself is only scaled by whole pixels, so every module stays sharp and
   the code scans exactly like the original. Text is set as a dot-matrix, the landing's Doto accent,
   so no font has to be loaded on the server. */

/** An RGBA image, 8 bits per channel. */
export interface Rgba {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Decodes a non-interlaced PNG of any colour type and bit depth into RGBA.
 *
 * @param png PNG bytes.
 * @returns The image.
 * @throws When the bytes are not a PNG this decoder supports.
 */
export function decodePng(png: Uint8Array): Rgba {
  const buffer = Buffer.from(png);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a png");
  let offset = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  let paletteAlpha: Buffer | null = null;
  const idat: Buffer[] = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8]!;
      colorType = body[9]!;
      interlace = body[12]!;
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") paletteAlpha = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
  }
  if (width === 0 || height === 0 || width > 4096 || height > 4096) throw new Error("bad png size");
  if (interlace !== 0) throw new Error("interlaced png");
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (channels === undefined || ![1, 2, 4, 8, 16].includes(depth)) throw new Error("unsupported png");
  if (colorType === 3 && palette === null) throw new Error("palette missing");

  const raw = inflateSync(Buffer.concat(idat));
  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  if (raw.length < (stride + 1) * height) throw new Error("truncated png");
  const rows = new Uint8Array(stride * height);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = rows.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i += 1) {
      const a = i >= bpp ? out[i - bpp]! : 0;
      const b = previous[i]!;
      const c = i >= bpp ? previous[i - bpp]! : 0;
      let predictor = 0;
      if (filter === 1) predictor = a;
      else if (filter === 2) predictor = b;
      else if (filter === 3) predictor = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[i] = (line[i]! + predictor) & 0xff;
    }
    previous = out;
  }

  const data = new Uint8Array(width * height * 4);
  const max = (1 << Math.min(depth, 8)) - 1;
  const sample = (row: Uint8Array, x: number, channel: number): number => {
    if (depth === 8) return row[x * channels + channel]!;
    if (depth === 16) return row[(x * channels + channel) * 2]!;
    const bit = x * depth;
    return (row[bit >> 3]! >> (8 - depth - (bit & 7))) & max;
  };
  for (let y = 0; y < height; y += 1) {
    const row = rows.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 4;
      if (colorType === 3) {
        const index = sample(row, x, 0);
        data[o] = palette![index * 3] ?? 0;
        data[o + 1] = palette![index * 3 + 1] ?? 0;
        data[o + 2] = palette![index * 3 + 2] ?? 0;
        data[o + 3] = paletteAlpha?.[index] ?? 255;
      } else if (colorType === 0 || colorType === 4) {
        const gray = depth < 8 ? Math.round((sample(row, x, 0) * 255) / max) : sample(row, x, 0);
        data[o] = gray;
        data[o + 1] = gray;
        data[o + 2] = gray;
        data[o + 3] = colorType === 4 ? sample(row, x, 1) : 255;
      } else {
        data[o] = sample(row, x, 0);
        data[o + 1] = sample(row, x, 1);
        data[o + 2] = sample(row, x, 2);
        data[o + 3] = colorType === 6 ? sample(row, x, 3) : 255;
      }
    }
  }
  return { width, height, data };
}

function chunk(type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/**
 * Encodes an opaque RGB PNG (alpha is dropped; the frame is always opaque).
 *
 * @param image RGBA image.
 * @returns PNG bytes.
 */
export function encodePng(image: Rgba): Buffer {
  const { width, height, data } = image;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const base = y * (stride + 1);
    raw[base] = 1; // Sub filter: large flat areas compress to almost nothing.
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        const value = data[o + c]!;
        const left = x > 0 ? data[o - 4 + c]! : 0;
        raw[base + 1 + x * 3 + c] = (value - left) & 0xff;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0))]);
}

/* ——— Drawing ——— */

type Rgb = readonly [number, number, number];

const PAPER: Rgb = [244, 243, 238];
const INK: Rgb = [12, 13, 16];
const INK_3: Rgb = [127, 132, 144];
const BLUE: Rgb = [51, 75, 255];
const TEAL: Rgb = [0, 201, 167];
const WHITE: Rgb = [255, 255, 255];

class Canvas {
  readonly data: Uint8Array;

  constructor(readonly width: number, readonly height: number, fill: Rgb) {
    this.data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      this.data[i * 4] = fill[0];
      this.data[i * 4 + 1] = fill[1];
      this.data[i * 4 + 2] = fill[2];
      this.data[i * 4 + 3] = 255;
    }
  }

  blend(x: number, y: number, color: Rgb, alpha: number): void {
    if (alpha <= 0 || x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const a = Math.min(1, alpha);
    const o = (y * this.width + x) * 4;
    for (let c = 0; c < 3; c += 1) this.data[o + c] = Math.round(this.data[o + c]! * (1 - a) + color[c]! * a);
  }

  /** Paints pixels in a box; `paint` returns coverage and colour for a pixel centre. */
  shade(x0: number, y0: number, x1: number, y1: number, paint: (x: number, y: number) => readonly [Rgb, number] | null): void {
    const left = Math.max(0, Math.floor(x0));
    const top = Math.max(0, Math.floor(y0));
    const right = Math.min(this.width, Math.ceil(x1));
    const bottom = Math.min(this.height, Math.ceil(y1));
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) {
        const hit = paint(x + 0.5, y + 0.5);
        if (hit !== null) this.blend(x, y, hit[0], hit[1]);
      }
    }
  }

  toImage(): Rgba {
    return { width: this.width, height: this.height, data: this.data };
  }
}

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Signed distance to a rounded rectangle; negative inside. */
function roundRectDistance(px: number, py: number, x: number, y: number, w: number, h: number, r: number): number {
  const qx = Math.abs(px - (x + w / 2)) - (w / 2 - r);
  const qy = Math.abs(py - (y + h / 2)) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function fillRoundRect(canvas: Canvas, x: number, y: number, w: number, h: number, r: number, color: Rgb | ((px: number, py: number) => Rgb), alpha = 1): void {
  canvas.shade(x - 1, y - 1, x + w + 1, y + h + 1, (px, py) => {
    const coverage = clamp01(0.5 - roundRectDistance(px, py, x, y, w, h, r));
    return coverage === 0 ? null : [typeof color === "function" ? color(px, py) : color, coverage * alpha];
  });
}

function fillCircle(canvas: Canvas, cx: number, cy: number, r: number, color: Rgb, alpha = 1): void {
  canvas.shade(cx - r - 1, cy - r - 1, cx + r + 1, cy + r + 1, (px, py) => {
    const coverage = clamp01(r + 0.5 - Math.hypot(px - cx, py - cy));
    return coverage === 0 ? null : [color, coverage * alpha];
  });
}

/** Even-odd polygon fill with 4×4 supersampling for clean edges. */
function fillPolygon(canvas: Canvas, points: ReadonlyArray<readonly [number, number]>, color: Rgb): void {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const inside = (px: number, py: number): boolean => {
    let hit = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const [xi, yi] = points[i]!;
      const [xj, yj] = points[j]!;
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  canvas.shade(Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1, (px, py) => {
    let count = 0;
    for (let sy = 0; sy < 4; sy += 1) for (let sx = 0; sx < 4; sx += 1) if (inside(px - 0.5 + (sx + 0.5) / 4, py - 0.5 + (sy + 0.5) / 4)) count += 1;
    return count === 0 ? null : [color, count / 16];
  });
}

/** One petal of the mark in its 200-unit space: two arcs around (100, 100), a curve and a line. */
function petal(): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  const arc = (r: number, from: number, to: number) => {
    const steps = 48;
    for (let i = 0; i <= steps; i += 1) {
      const angle = from + ((to - from) * i) / steps;
      points.push([100 + r * Math.cos(angle), 100 + r * Math.sin(angle)]);
    }
  };
  const deg = Math.PI / 180;
  arc(98, Math.atan2(59.14, -78.14), 270 * deg);
  for (let i = 1; i <= 16; i += 1) {
    const t = i / 16;
    const u = 1 - t;
    points.push([u * u * u * 100 + 3 * u * u * t * 114 + 3 * u * t * t * 127 + t * t * t * 141, u * u * u * 2 + 3 * u * u * t * 2 + 3 * u * t * t * 4 + t * t * t * 8]);
  }
  points.push([113, 54.83]);
  arc(47, Math.atan2(-45.17, 13), Math.atan2(22.35, -41.35) - 2 * Math.PI);
  return points;
}

/** The Oh My Router mark (two blue petals and the teal signal dot), `size` pixels square. */
function drawMark(canvas: Canvas, x: number, y: number, size: number): void {
  const s = size / 224;
  const place = ([px, py]: readonly [number, number]): [number, number] => [x + (px + 12) * s, y + (py + 12) * s];
  const one = petal();
  fillPolygon(canvas, one.map(place), BLUE);
  fillPolygon(canvas, one.map(([px, py]) => place([200 - py, 200 - px])), BLUE);
  fillCircle(canvas, x + 178 * s, y + 46 * s, 28 * s, TEAL);
}

/* 5×7 dot-matrix glyphs. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  A: [" ### ", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  B: ["#### ", "#   #", "#   #", "#### ", "#   #", "#   #", "#### "],
  C: [" ####", "#    ", "#    ", "#    ", "#    ", "#    ", " ####"],
  D: ["#### ", "#   #", "#   #", "#   #", "#   #", "#   #", "#### "],
  E: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#####"],
  F: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#    "],
  G: [" ####", "#    ", "#    ", "#  ##", "#   #", "#   #", " ####"],
  H: ["#   #", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  I: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "#####"],
  J: ["  ###", "   # ", "   # ", "   # ", "   # ", "#  # ", " ##  "],
  K: ["#   #", "#  # ", "# #  ", "##   ", "# #  ", "#  # ", "#   #"],
  L: ["#    ", "#    ", "#    ", "#    ", "#    ", "#    ", "#####"],
  M: ["#   #", "## ##", "# # #", "# # #", "#   #", "#   #", "#   #"],
  N: ["#   #", "##  #", "# # #", "#  ##", "#   #", "#   #", "#   #"],
  O: [" ### ", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  P: ["#### ", "#   #", "#   #", "#### ", "#    ", "#    ", "#    "],
  Q: [" ### ", "#   #", "#   #", "#   #", "# # #", "#  # ", " ## #"],
  R: ["#### ", "#   #", "#   #", "#### ", "# #  ", "#  # ", "#   #"],
  S: [" ####", "#    ", "#    ", " ### ", "    #", "    #", "#### "],
  T: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "  #  "],
  U: ["#   #", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  V: ["#   #", "#   #", "#   #", "#   #", "#   #", " # # ", "  #  "],
  W: ["#   #", "#   #", "#   #", "# # #", "# # #", "## ##", "#   #"],
  X: ["#   #", "#   #", " # # ", "  #  ", " # # ", "#   #", "#   #"],
  Y: ["#   #", "#   #", " # # ", "  #  ", "  #  ", "  #  ", "  #  "],
  Z: ["#####", "    #", "   # ", "  #  ", " #   ", "#    ", "#####"],
  "0": [" ### ", "#   #", "#  ##", "# # #", "##  #", "#   #", " ### "],
  "1": ["  #  ", " ##  ", "  #  ", "  #  ", "  #  ", "  #  ", " ### "],
  "2": [" ### ", "#   #", "    #", "   # ", "  #  ", " #   ", "#####"],
  "3": ["#####", "   # ", "  #  ", "   # ", "    #", "#   #", " ### "],
  "4": ["   # ", "  ## ", " # # ", "#  # ", "#####", "   # ", "   # "],
  "5": ["#####", "#    ", "#### ", "    #", "    #", "#   #", " ### "],
  "6": ["  ## ", " #   ", "#    ", "#### ", "#   #", "#   #", " ### "],
  "7": ["#####", "    #", "   # ", "  #  ", " #   ", " #   ", " #   "],
  "8": [" ### ", "#   #", "#   #", " ### ", "#   #", "#   #", " ### "],
  "9": [" ### ", "#   #", "#   #", " ####", "    #", "   # ", " ##  "],
  ".": ["     ", "     ", "     ", "     ", "     ", "     ", "  #  "],
  "-": ["     ", "     ", "     ", " ### ", "     ", "     ", "     "],
  "/": ["    #", "    #", "   # ", "  #  ", " #   ", "#    ", "#    "],
  ":": ["     ", "  #  ", "     ", "     ", "     ", "  #  ", "     "],
  "·": ["     ", "     ", "     ", "  #  ", "     ", "     ", "     "],
  " ": ["     ", "     ", "     ", "     ", "     ", "     ", "     "],
};

/** Width in pixels of dot-matrix text at a given cell size. */
function dotWidth(text: string, cell: number): number {
  return (text.length * 6 - 1) * cell;
}

/** Sets text as lit LED dots; `ghost` also prints the unlit dots faintly, like a status board. */
function drawDots(canvas: Canvas, text: string, x: number, y: number, cell: number, color: Rgb, ghost = 0): void {
  const radius = cell * 0.4;
  [...text.toUpperCase()].forEach((char, index) => {
    const glyph = GLYPHS[char] ?? GLYPHS[" "]!;
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 5; col += 1) {
        const lit = glyph[row]![col] === "#";
        if (!lit && ghost === 0) continue;
        fillCircle(canvas, x + (index * 6 + col) * cell + cell / 2, y + row * cell + cell / 2, radius, color, lit ? 1 : ghost);
      }
    }
  });
}

/** Formats rupiah for the frame: "RP 13.537". */
function rupiah(amount: number): string {
  return `RP ${Math.round(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

/**
 * Puts the gateway's QRIS inside an Oh My Router frame: paper ground with the brand's blue and
 * teal light, the mark and name on top, the QR on a white card ringed by a blue-to-teal border
 * with scanner corners, and the amount set large below.
 *
 * @param qr The gateway's QR image.
 * @param options Amount and the host printed at the foot.
 * @returns The framed image.
 */
export function frameQris(qr: Rgba, options: { readonly amountIdr: number; readonly host: string }): Rgba {
  // Whole-pixel scale only, so modules keep hard edges; large codes are kept 1:1.
  const rounded = Math.max(1, Math.round(760 / qr.width));
  const scale = qr.width * rounded <= 1100 ? rounded : Math.max(1, Math.floor(760 / qr.width));
  const qrSize = qr.width * scale;
  const qrHeight = qr.height * scale;
  const pad = 44; // white margin inside the card, on top of the code's own quiet zone
  const ring = 10;
  const side = 112;
  const cardW = qrSize + pad * 2;
  const cardH = qrHeight + pad * 2;
  const width = cardW + ring * 2 + side * 2;
  const headerH = 200;
  const cardTop = headerH;
  const amountTop = cardTop + cardH + ring * 2 + 70;
  const amountText = rupiah(options.amountIdr);
  const amountCell = Math.max(6, Math.min(16, Math.floor((width - 160) / (amountText.length * 6))));
  const footTop = amountTop + 28 + amountCell * 7 + 64;
  const height = footTop + 7 * 5 + 72;
  const canvas = new Canvas(width, height, PAPER);

  // Light from above in the brand's two colours, as on the landing.
  canvas.shade(0, 0, width, height, (px, py) => {
    const blue = Math.exp(-(((px - width * 0.22) ** 2) / (2 * (width * 0.34) ** 2) + ((py - height * 0.08) ** 2) / (2 * (height * 0.26) ** 2)));
    const teal = Math.exp(-(((px - width * 0.86) ** 2) / (2 * (width * 0.26) ** 2) + ((py - height * 0.02) ** 2) / (2 * (height * 0.2) ** 2)));
    const lowBlue = Math.exp(-(((px - width * 0.7) ** 2) / (2 * (width * 0.4) ** 2) + ((py - height * 1.02) ** 2) / (2 * (height * 0.18) ** 2)));
    const tint = mix(mix(PAPER, BLUE, 0.2 * blue + 0.1 * lowBlue), TEAL, 0.16 * teal);
    return [tint, 1];
  });

  // Header: mark and name.
  const nameCell = 8;
  const name = "OH MY ROUTER";
  const markSize = 84;
  const headerW = markSize + 26 + dotWidth(name, nameCell);
  const headerX = Math.round((width - headerW) / 2);
  drawMark(canvas, headerX, 62, markSize);
  drawDots(canvas, name, headerX + markSize + 26, 62 + (markSize - nameCell * 7) / 2, nameCell, INK);

  // Card: soft shadow, gradient border, white face.
  const outerX = side;
  const outerY = cardTop;
  const outerW = cardW + ring * 2;
  const outerH = cardH + ring * 2;
  canvas.shade(outerX - 60, outerY - 30, outerX + outerW + 60, outerY + outerH + 90, (px, py) => {
    const d = roundRectDistance(px, py - 22, outerX, outerY, outerW, outerH, 48);
    const a = 0.16 * (1 - clamp01((d + 10) / 70));
    return a <= 0 ? null : [mix(INK, BLUE, 0.35), a * a * 2.2];
  });
  fillRoundRect(canvas, outerX, outerY, outerW, outerH, 48, (px, py) => mix(BLUE, TEAL, clamp01(((px - outerX) / outerW) * 0.6 + ((py - outerY) / outerH) * 0.4)));
  fillRoundRect(canvas, outerX + ring, outerY + ring, cardW, cardH, 38, WHITE);

  // The code itself, composited over white and scaled by whole pixels.
  const qrX = outerX + ring + pad;
  const qrY = outerY + ring + pad;
  for (let y = 0; y < qrHeight; y += 1) {
    const sy = Math.floor(y / scale);
    for (let x = 0; x < qrSize; x += 1) {
      const sx = Math.floor(x / scale);
      const o = (sy * qr.width + sx) * 4;
      const a = qr.data[o + 3]! / 255;
      const target = ((qrY + y) * width + qrX + x) * 4;
      for (let c = 0; c < 3; c += 1) canvas.data[target + c] = Math.round(qr.data[o + c]! * a + 255 * (1 - a));
    }
  }

  // Scanner corners in the card's margin, clear of the code's quiet zone.
  const inset = 16;
  const arm = 56;
  const thick = 7;
  const cx0 = outerX + ring + inset;
  const cy0 = outerY + ring + inset;
  const cx1 = outerX + ring + cardW - inset;
  const cy1 = outerY + ring + cardH - inset;
  for (const [x, y, dx, dy] of [[cx0, cy0, 1, 1], [cx1, cy0, -1, 1], [cx0, cy1, 1, -1], [cx1, cy1, -1, -1]] as const) {
    fillRoundRect(canvas, dx > 0 ? x : x - arm, dy > 0 ? y : y - thick, arm, thick, thick / 2, BLUE);
    fillRoundRect(canvas, dx > 0 ? x : x - thick, dy > 0 ? y : y - arm, thick, arm, thick / 2, BLUE);
  }

  // QRIS label on the border, like a tab.
  const tabCell = 4;
  const tabText = "QRIS";
  const tabW = dotWidth(tabText, tabCell) + 36;
  const tabX = Math.round((width - tabW) / 2);
  fillRoundRect(canvas, tabX, outerY + outerH - 18, tabW, 36, 18, INK);
  drawDots(canvas, tabText, tabX + 18, outerY + outerH - 18 + (36 - tabCell * 7) / 2, tabCell, WHITE);

  // Amount: label, then the total lit large in blue over its unlit board.
  const label = "TOTAL";
  drawDots(canvas, label, Math.round((width - dotWidth(label, 4)) / 2), amountTop, 4, INK_3);
  drawDots(canvas, amountText, Math.round((width - dotWidth(amountText, amountCell)) / 2), amountTop + 28 + 16, amountCell, BLUE, 0.08);

  // Foot: where the payment goes.
  const host = options.host.toUpperCase().replace(/[^A-Z0-9./:-]/g, "").slice(0, 40);
  if (host.length > 0) drawDots(canvas, host, Math.round((width - dotWidth(host, 5)) / 2), footTop, 5, INK_3);

  return canvas.toImage();
}

/**
 * Frames a gateway QRIS PNG for Telegram. Any failure returns the original image, so a payment is
 * never blocked by the decoration.
 *
 * @param qrPngBase64 The gateway's PNG, base64.
 * @param amountIdr Exact amount to pay.
 * @param publicOrigin Router origin; its host is printed at the foot.
 * @returns Framed PNG as base64, or the original.
 */
export function brandQrisPng(qrPngBase64: string, amountIdr: number, publicOrigin: string | null): string {
  try {
    let host = "";
    try {
      host = publicOrigin ? new URL(publicOrigin).host : "";
    } catch {
      host = "";
    }
    const framed = frameQris(decodePng(Buffer.from(qrPngBase64, "base64")), { amountIdr, host });
    return encodePng(framed).toString("base64");
  } catch (error) {
    console.warn(`[telegram] QRIS frame skipped: ${String(error)}`);
    return qrPngBase64;
  }
}
