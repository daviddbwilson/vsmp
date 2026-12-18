#!/usr/bin/env python3
"""Turn a film into finished TRMNL X frames: one 4-bit grayscale PNG per second of film.

For each second it loads every frame, drops blank ones (fades, cuts to black), keeps the sharpest,
letterboxes it to 1872x1404 and applies a fixed tone curve and a 16-gray Floyd-Steinberg dither.
The Worker serves these files as they are.

    ingest/vsmp-frames.py FILM "Title" --out DIR [--start SECONDS]

writes DIR/films/<id>/c/<n>.png and DIR/films/<id>/meta.json: the layout of the R2 bucket.
--start skips studio logos at the front. Safe to re-run: finished seconds are skipped.
Needs ffmpeg, ffprobe and python3 with numpy, pillow and numba.
"""
import argparse
import hashlib
import json
import os
import shutil
import struct
import subprocess
import time
import zlib
from multiprocessing import Pool

import numpy as np
from numba import njit
from PIL import Image, ImageFilter

W, H = 1872, 1404
PNG_LIMIT = 740_000  # the firmware rejects images of 750,000 bytes or more


def probe(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height:format=duration", "-of", "json", "--", path],
        capture_output=True, check=True).stdout
    j = json.loads(out)
    s = j["streams"][0]
    return s["width"], s["height"], float(j["format"]["duration"])


def read_second(path, t, w, h):
    """Every frame in [t, t+1) as a uint8 array (n, h, w); 0 is black, 255 white."""
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-t", "1", "-i", path,
         "-vf", "format=gray", "-f", "rawvideo", "-"], capture_output=True).stdout
    n = len(raw) // (w * h)
    return np.frombuffer(raw[:n * w * h], np.uint8).reshape(n, h, w)


def is_blank(f):
    """A fade, a cut to black or a white flash: almost no variation across the frame."""
    return float(f.std()) < 4.0


def sharpness(f):
    """Variance of the Laplacian. Only compared between frames of the same second."""
    g = f.astype(np.float32)
    lap = 4 * g[1:-1, 1:-1] - g[:-2, 1:-1] - g[2:, 1:-1] - g[1:-1, :-2] - g[1:-1, 2:]
    return float(lap.var())


def tone(pic, black=0.03, white=0.97, gamma=0.85, radius=1.5, amount=0.8):
    """The same curve for every frame (clip a little at each end, lift the midtones), then a light sharpen."""
    pic = np.clip((pic - black) / (white - black), 0, 1) ** gamma
    im = Image.fromarray(np.uint8(pic * 255 + 0.5))
    soft = np.asarray(im.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255
    return np.clip(pic + amount * (pic - soft), 0, 1)


@njit(cache=True)
def floyd_steinberg(buf, n):
    h, w = buf.shape
    out = np.empty((h, w), np.uint8)
    m = n - 1
    for y in range(h):
        for x in range(w):
            v = buf[y, x]
            q = int(v * m + 0.5)
            if q < 0:
                q = 0
            elif q > m:
                q = m
            out[y, x] = q
            e = v - q / m
            if x + 1 < w:
                buf[y, x + 1] += e * 0.4375
            if y + 1 < h:
                if x > 0:
                    buf[y + 1, x - 1] += e * 0.1875
                buf[y + 1, x] += e * 0.3125
                if x + 1 < w:
                    buf[y + 1, x + 1] += e * 0.0625
    return out


def _chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def png4(levels16):
    """Encode an HxW array of values 0..15 as a 4-bit grayscale PNG."""
    h, w = levels16.shape
    packed = (levels16[:, 0::2] << 4) | levels16[:, 1::2]
    # Sub filter (type 1): dithered rows compress a little smaller than unfiltered.
    rows = np.empty((h, packed.shape[1] + 1), np.uint8)
    rows[:, 0] = 1
    rows[:, 1] = packed[:, 0]
    rows[:, 2:] = packed[:, 1:] - packed[:, :-1]
    ihdr = struct.pack(">IIBBBBB", w, h, 4, 0, 0, 0, 0)
    for level in (6, 9):
        data = (b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr)
                + _chunk(b"IDAT", zlib.compress(rows.tobytes(), level)) + _chunk(b"IEND", b""))
        if len(data) < PNG_LIMIT:
            break
    return data


def do_second(job):
    path, w, h, folder, i, t = job
    frames = read_second(path, t, w, h)
    keep = [k for k in range(len(frames)) if not is_blank(frames[k])]
    if not keep:
        return {"i": i, "blank": True}
    best = max(keep, key=lambda k: sharpness(frames[k]))
    ph = min(H, round(h * W / w) // 2 * 2)
    pic = np.asarray(Image.fromarray(frames[best]).resize((W, ph), Image.LANCZOS), dtype=np.float32) / 255
    canvas = np.zeros((H, W), np.uint8)  # black bars
    y0 = (H - ph) // 2
    canvas[y0:y0 + ph] = floyd_steinberg(tone(pic), 16)
    data = png4(canvas)
    if len(data) >= PNG_LIMIT:  # very grainy: 4 grays always fits
        canvas[y0:y0 + ph] = floyd_steinberg(tone(pic), 4) * 5
        data = png4(canvas)
    write(os.path.join(folder, f"{i}.png"), data)
    return {"i": i, "bytes": len(data)}


def write(path, data):
    tmp = path + ".tmp"  # an uploader watching the folder never sees a half-written file
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("film")
    ap.add_argument("title")
    ap.add_argument("--out", required=True)
    ap.add_argument("--start", type=float, default=0, help="film seconds to skip at the front (studio logos)")
    ap.add_argument("--max-seconds", type=float, default=0, help="stop after this long; run again to carry on")
    ap.add_argument("--workers", type=int, default=os.cpu_count() or 4)
    a = ap.parse_args()

    w, h, duration = probe(a.film)
    count = int(duration - a.start)
    film_id = hashlib.sha256(a.title.encode()).hexdigest()[:6]  # same id as ingest/vsmp-add gives this title
    base = os.path.join(a.out, "films", film_id)
    folder = os.path.join(base, "c")
    os.makedirs(folder, exist_ok=True)
    log = os.path.join(base, "frames.log")  # not a .json or .png, so uploaders ignore it
    seen = {}
    if os.path.exists(log):
        for line in open(log):
            r = json.loads(line)
            seen[r["i"]] = r

    floyd_steinberg(np.zeros((2, 2), np.float32), 16)  # compile before the workers fork
    began = time.time()
    todo = [(a.film, w, h, folder, i, a.start + i) for i in range(count) if i not in seen]
    batch = a.workers * 4
    with Pool(a.workers) as pool, open(log, "a") as fh:
        for b in range(0, len(todo), batch):
            if a.max_seconds and time.time() - began > a.max_seconds:
                break
            for r in pool.map(do_second, todo[b:b + batch], chunksize=1):
                fh.write(json.dumps(r) + "\n")
                seen[r["i"]] = r
            fh.flush()

    # A blank second shows its neighbour: the last picture before it, or the first one after at the very start.
    good = sorted(i for i, r in seen.items() if not r.get("blank"))
    filled = 0
    for i in sorted(i for i, r in seen.items() if r.get("blank")):
        dst = os.path.join(folder, f"{i}.png")
        before = [g for g in good if g < i]
        src = before[-1] if before else (good[0] if good else None)
        if src is not None and not os.path.exists(dst):
            shutil.copyfile(os.path.join(folder, f"{src}.png"), dst + ".tmp")
            os.replace(dst + ".tmp", dst)
            filled += 1
    if len(seen) == count:
        write(os.path.join(base, "meta.json"), json.dumps({"title": a.title, "frameCount": count}).encode())
    print(f"{film_id} {a.title}: {len(seen)}/{count} seconds done, {len(seen) - len(good)} blank, "
          f"{filled} filled this run, {time.time() - began:.0f}s")


if __name__ == "__main__":
    main()
