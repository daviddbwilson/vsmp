import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { decode } from "jpeg-js";
import { describe, expect, it } from "vitest";
import { dither16, H, render, W } from "../src/render";

const FIXTURES = ["clean.jpg", "grainy.jpg", "letterbox.jpg"];
const fixture = (name: string) => new Uint8Array(readFileSync(`test/fixtures/${name}`));

// Decodes the PNG with Pillow, independently of our encoder: mode, size, distinct values, and a hash of the pixels.
const PIL = `
import hashlib, json, sys
from PIL import Image
im = Image.open(sys.argv[1]); im.load()
raw = im.tobytes()
print(json.dumps([im.mode, im.size[0], im.size[1], sorted(set(raw)), hashlib.sha256(raw).hexdigest()]))
`;
const hasPillow = (() => {
  try {
    execFileSync("python3", ["-I", "-c", "import PIL"], { stdio: "ignore" });
    return true;
  } catch {
    console.warn("python3 with Pillow not found: skipping the independent PNG decode check");
    return false;
  }
})();

async function sha256(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("render", () => {
  for (const name of FIXTURES) {
    it(`${name} -> 1872x1404 4-bit grayscale PNG under 750,000 bytes`, async () => {
      const t0 = performance.now();
      const out = await render(fixture(name));
      console.log(`${name}: ${out.type} ${out.body.length} bytes in ${(performance.now() - t0).toFixed(0)} ms`);

      expect(out.type).toBe("image/png");
      expect(out.body.length).toBeLessThan(750_000);
      const dv = new DataView(out.body.buffer, out.body.byteOffset);
      expect(String.fromCharCode(...out.body.subarray(12, 16))).toBe("IHDR");
      expect([dv.getUint32(16), dv.getUint32(20), out.body[24], out.body[25]]).toEqual([1872, 1404, 4, 0]);
    });

    it.skipIf(!hasPillow)(`${name}: Pillow decodes exactly our dither output (needs python3 + Pillow)`, async () => {
      const jpeg = fixture(name);
      const path = `/tmp/vsmp-render-${name}.png`;
      writeFileSync(path, (await render(jpeg)).body);
      const [mode, w, h, values, hash] = JSON.parse(execFileSync("python3", ["-I", "-c", PIL, path], { encoding: "utf8" }));
      expect([mode, w, h]).toEqual(["L", 1872, 1404]);
      for (const v of values) expect(v % 17).toBe(0);
      const expected = dither16(decode(jpeg, { useTArray: true, formatAsRGBA: false }).data).map((q) => q * 17);
      expect(hash).toBe(await sha256(expected));
    });
  }

  it("letterbox bars stay black", async () => {
    const levels = dither16(decode(fixture("letterbox.jpg"), { useTArray: true, formatAsRGBA: false }).data);
    expect(levels.subarray(0, W * 300).every((q) => q === 0)).toBe(true);
    expect(levels.subarray(W * (H - 300)).every((q) => q === 0)).toBe(true);
  });

  it("falls back to the stored JPEG when the PNG is too big", async () => {
    const jpeg = fixture("grainy.jpg");
    const out = await render(jpeg, 1000);
    expect(out.type).toBe("image/jpeg");
    expect(out.body).toBe(jpeg);
  });
});
