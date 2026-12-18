import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { brandQrisPng, decodePng, encodePng, frameQris, type Rgba } from "./qris-frame.js";

/** A 21×21 checker "code" with a black module at (0, 0). */
function code(): Rgba {
  const width = 21;
  const data = new Uint8Array(width * width * 4);
  for (let y = 0; y < width; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = (x + y) % 2 === 0 ? 0 : 255;
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { width, height: width, data };
}

/** A 1-bit grayscale PNG, the smallest format a gateway may send. */
function onebit(rows: string[]): Buffer {
  const width = rows[0]!.length;
  const raw = Buffer.concat(rows.map((row) => {
    const bytes = Buffer.alloc(1 + Math.ceil(width / 8));
    [...row].forEach((c, x) => { if (c === "1") bytes[1 + (x >> 3)]! |= 0x80 >> (x & 7); });
    return bytes;
  }));
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    return Buffer.concat([len, Buffer.from(type, "latin1"), body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(rows.length, 4); ihdr[8] = 1; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

describe("QRIS frame", () => {
  test("PNG encode and decode round-trip", () => {
    const image = code();
    const back = decodePng(encodePng(image));
    expect(back.width).toBe(21);
    expect([...back.data]).toEqual([...image.data]);
  });

  test("decodes 1-bit grayscale", () => {
    const image = decodePng(onebit(["10", "01"]));
    expect([image.data[0], image.data[4], image.data[8], image.data[12]]).toEqual([255, 0, 0, 255]);
  });

  test("the code is copied module for module, scaled by whole pixels", () => {
    const framed = frameQris(code(), { amountIdr: 13537, host: "router.test" });
    // Find the top-left black module: it starts a run of identical black pixels as wide as one module.
    let start = -1;
    for (let i = 0; i < framed.width * framed.height && start < 0; i += 1) {
      const o = i * 4;
      if (framed.data[o] === 0 && framed.data[o + 1] === 0 && framed.data[o + 2] === 0) start = i;
    }
    expect(start).toBeGreaterThan(0);
    const x0 = start % framed.width;
    const y0 = Math.floor(start / framed.width);
    let module = 0;
    while (framed.data[(y0 * framed.width + x0 + module) * 4] === 0) module += 1;
    expect(module).toBe(Math.round(760 / 21));
    for (let y = 0; y < 21; y += 1) {
      for (let x = 0; x < 21; x += 1) {
        const o = ((y0 + y * module + 1) * framed.width + x0 + x * module + 1) * 4;
        expect(framed.data[o]).toBe((x + y) % 2 === 0 ? 0 : 255);
      }
    }
  });

  test("a broken image falls back to the original", () => {
    expect(brandQrisPng("bm90IGEgcG5n", 1000, "https://router.test")).toBe("bm90IGEgcG5n");
  });
});
