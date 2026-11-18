import { decode } from "jpeg-js";

export const W = 1872;
export const H = 1404;
export const PNG_LIMIT = 740_000; // the firmware rejects PNGs of 750,000 bytes or more; keep 10 KB of headroom

// Tone curve applied before dithering; tune by eye on the panel (see README).
export const TONE = { black: 8, white: 247, gamma: 0.9 };

const LUT = new Uint8Array(256).map((_, v) => {
  const t = Math.min(Math.max((v - TONE.black) / (TONE.white - TONE.black), 0), 1);
  return Math.round(255 * Math.pow(t, TONE.gamma));
});

export type Rendered = { body: Uint8Array; type: "image/png" | "image/jpeg" };

// JPEG frame -> tone LUT -> Floyd–Steinberg to 16 levels -> 4-bit grayscale PNG. Falls back to the JPEG
// (which the firmware dithers itself) if the PNG would be too big.
export async function render(jpeg: Uint8Array, limit = PNG_LIMIT): Promise<Rendered> {
  const img = decode(jpeg, { useTArray: true, formatAsRGBA: false });
  if (img.width !== W || img.height !== H) throw new Error(`frame is ${img.width}x${img.height}, want ${W}x${H}`);
  const png = await encodePng4(dither16(img.data));
  return png.length < limit ? { body: png, type: "image/png" } : { body: jpeg, type: "image/jpeg" };
}

// RGB bytes in, one level 0..15 per pixel out.
export function dither16(rgb: Uint8Array): Uint8Array {
  const out = new Uint8Array(W * H);
  let cur = new Float32Array(W + 2);
  let next = new Float32Array(W + 2);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 3;
      const v = LUT[(rgb[p] * 77 + rgb[p + 1] * 150 + rgb[p + 2] * 29) >> 8] + cur[x + 1];
      const q = v <= 0 ? 0 : v >= 255 ? 15 : Math.round(v / 17);
      const e = v - q * 17;
      out[y * W + x] = q;
      cur[x + 2] += (e * 7) / 16;
      next[x] += (e * 3) / 16;
      next[x + 1] += (e * 5) / 16;
      next[x + 2] += e / 16;
    }
    [cur, next] = [next, cur];
    next.fill(0);
  }
  return out;
}

export async function encodePng4(levels: Uint8Array): Promise<Uint8Array> {
  // Rows use PNG filter 1 (Sub). On dithered frames it compresses about 5% smaller than filter 0, and Up and
  // Paeth are worse. That keeps more grainy frames under the limit.
  const rowBytes = W / 2 + 1;
  const raw = new Uint8Array(rowBytes * H);
  for (let y = 0; y < H; y++) {
    const o = y * rowBytes;
    const s = y * W;
    raw[o] = 1;
    let prev = 0;
    for (let x = 0; x < W; x += 2) {
      const b = (levels[s + x] << 4) | levels[s + x + 1];
      raw[o + 1 + (x >> 1)] = (b - prev) & 0xff;
      prev = b;
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W);
  dv.setUint32(4, H);
  ihdr.set([4, 0, 0, 0, 0], 8); // bit depth 4, colour type 0 (grayscale), deflate, filter method 0, no interlace
  const idat = await deflate(raw);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// "deflate" is zlib-wrapped, which is what PNG's IDAT expects.
async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const c = new Uint8Array(12 + data.length);
  const dv = new DataView(c.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) c[4 + i] = type.charCodeAt(i);
  c.set(data, 8);
  dv.setUint32(8 + data.length, crc32(c.subarray(4, 8 + data.length)));
  return c;
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
