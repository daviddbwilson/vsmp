#!/usr/bin/env python3
"""Turn a film into TRMNL frames: one grayscale picture per second of film, sized for the panel.

    --panel x    TRMNL X:  1872x1404, 16 grays (the default)
    --panel og   TRMNL OG: 800x480, 4 grays (needs firmware 1.6 or newer on the device)

For each second it loads every frame, drops blank ones (fades, cuts to black), keeps the sharpest
and letterboxes it to the panel. For the X it saves a JPEG by default, which the Worker tones and
dithers when the device asks for it. With --png, and always for the OG, it applies a fixed tone curve
and a Floyd-Steinberg dither here and saves a finished PNG, which the Worker sends as it is.

    ingest/vsmp-frames.py FILM "Title" --out DIR [--panel x|og] [--start SECONDS] [--end SECONDS] [--png]

writes DIR/films/<id>/c/<n>.jpg (or .png) and DIR/films/<id>/meta.json: the layout of the R2 bucket.
--start skips studio logos at the front and --end stops before the end credits; both are positions in the
video file, in seconds. Safe to re-run: finished seconds are skipped.
Anamorphic sources (DVDs) are stretched to square pixels and HDR sources (PQ, HLG) are tone-mapped to SDR.
Needs ffmpeg, ffprobe and python3 with numpy and pillow; --png and --panel og also need numba.
Most people run this through ingest/vsmp-add, which also uploads the result.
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

import io

import numpy as np
from PIL import Image, ImageFilter

# Per panel: width, height, gray levels, PNG bit depth, byte limit, and the gray levels to fall back to when a
# grainy frame is too big. The firmware rejects images of 750,000 bytes or more on the X and 90,000 on the OG.
PANELS = {
    "x": (1872, 1404, 16, 4, 740_000, 4),
    "og": (800, 480, 4, 2, 88_000, 2),
}


HDR_TO_SDR = ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,"
              "zscale=t=bt709:m=bt709:r=tv,format=yuv420p,")


def probe(path):
    """Width and height in square pixels, duration in seconds, and the ffmpeg filter that gets there."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,sample_aspect_ratio,color_transfer:format=duration", "-of", "json", "--", path],
        capture_output=True, check=True).stdout
    j = json.loads(out)
    s = j["streams"][0]
    w, h = s["width"], s["height"]
    num, _, den = s.get("sample_aspect_ratio", "1:1").partition(":")
    sar = int(num) / int(den) if num.isdigit() and den.isdigit() and int(num) > 0 and int(den) > 0 else 1.0
    w = round(w * sar / 2) * 2
    hdr = s.get("color_transfer") in ("smpte2084", "arib-std-b67")
    if hdr:
        filters = subprocess.run(["ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True).stdout
        if " zscale " not in filters:
            raise SystemExit("this film is HDR, and this ffmpeg has no zscale filter to tone-map it; "
                             "install one built with libzimg (brew install ffmpeg)")
    vf = f"{HDR_TO_SDR if hdr else ''}scale={w}:{h},format=gray"
    return w, h, float(j["format"]["duration"]), vf


def read_second(path, t, w, h, vf):
    """Every frame in [t, t+1) as a uint8 array (n, h, w); 0 is black, 255 white."""
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-t", "1", "-i", path,
         "-vf", vf, "-f", "rawvideo", "-"], capture_output=True).stdout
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


def _floyd_steinberg(buf, n):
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


_fs = None


def floyd_steinberg(buf, n):
    global _fs
    if _fs is None:
        try:
            from numba import njit
        except ImportError:
            raise SystemExit("--png needs numba: python3 -m pip install numba")
        _fs = njit(cache=True)(_floyd_steinberg)
    return _fs(buf, n)


def _chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def png_gray(levels, bits, limit):
    """Encode an HxW array of gray levels (0 .. 2**bits - 1) as a grayscale PNG of that bit depth."""
    h, w = levels.shape
    per = 8 // bits  # pixels per byte; both panel widths divide evenly
    packed = np.zeros((h, w // per), np.uint8)
    for k in range(per):
        packed |= levels[:, k::per] << (8 - bits * (k + 1))
    # Sub filter (type 1): dithered rows compress a little smaller than unfiltered.
    rows = np.empty((h, packed.shape[1] + 1), np.uint8)
    rows[:, 0] = 1
    rows[:, 1] = packed[:, 0]
    rows[:, 2:] = packed[:, 1:] - packed[:, :-1]
    ihdr = struct.pack(">IIBBBBB", w, h, bits, 0, 0, 0, 0)
    for level in (6, 9):
        data = (b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr)
                + _chunk(b"IDAT", zlib.compress(rows.tobytes(), level)) + _chunk(b"IEND", b""))
        if len(data) < limit:
            break
    return data


def do_second(job):
    path, w, h, vf, png, panel, folder, i, t = job
    W, H, levels, bits, limit, fallback = PANELS[panel]
    frames = read_second(path, t, w, h, vf)
    keep = [k for k in range(len(frames)) if not is_blank(frames[k])]
    if not keep:
        return {"i": i, "blank": True}
    best = max(keep, key=lambda k: sharpness(frames[k]))
    # Fit inside the panel: bars above and below a wide film, or at the sides of a narrow one.
    pw, ph = W, round(h * W / w) // 2 * 2
    if ph > H:
        pw, ph = round(w * H / h) // 2 * 2, H
    pic = np.asarray(Image.fromarray(frames[best]).resize((pw, ph), Image.LANCZOS), dtype=np.float32) / 255
    canvas = np.zeros((H, W), np.uint8)  # black bars
    x0, y0 = (W - pw) // 2, (H - ph) // 2
    if not png:
        canvas[y0:y0 + ph, x0:x0 + pw] = np.uint8(pic * 255 + 0.5)
        for q in (92, 85, 75, 60, 40):
            buf = io.BytesIO()
            Image.fromarray(canvas).save(buf, "JPEG", quality=q)
            data = buf.getvalue()
            if len(data) < limit:
                break
        write(os.path.join(folder, f"{i}.jpg"), data)
        return {"i": i, "bytes": len(data)}
    canvas[y0:y0 + ph, x0:x0 + pw] = floyd_steinberg(tone(pic), levels)
    data = png_gray(canvas, bits, limit)
    if len(data) >= limit:  # very grainy: fewer grays compress much smaller
        canvas[y0:y0 + ph, x0:x0 + pw] = floyd_steinberg(tone(pic), fallback) * ((levels - 1) // (fallback - 1))
        data = png_gray(canvas, bits, limit)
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
    ap.add_argument("--end", type=float, default=0, help="film seconds at which to stop (the start of the end credits)")
    ap.add_argument("--max-seconds", type=float, default=0, help="stop after this long; run again to carry on")
    ap.add_argument("--panel", choices=sorted(PANELS), default="x", help="x = TRMNL X (default), og = TRMNL OG")
    ap.add_argument("--png", action="store_true", help="tone and dither here and save finished PNGs (always on for og)")
    ap.add_argument("--workers", type=int, default=os.cpu_count() or 4)
    a = ap.parse_args()

    w, h, duration, vf = probe(a.film)
    a.png = a.png or a.panel != "x"  # only the X path has a Worker renderer for JPEGs
    ext = "png" if a.png else "jpg"
    end = min(duration, a.end) if a.end else duration
    if end <= a.start:
        raise SystemExit("--end must be later than --start")
    count = int(end - a.start)
    film_id = hashlib.sha256(a.title.encode()).hexdigest()[:6]  # same id as ingest/vsmp-add gives this title
    base = os.path.join(a.out, "films", film_id)
    folder = os.path.join(base, "c")
    os.makedirs(folder, exist_ok=True)
    log = os.path.join(base, "frames.log")  # not a .json or .png, so uploaders ignore it
    seen = {}
    if os.path.exists(log):
        for line in open(log):
            r = json.loads(line)
            if r["i"] < count:  # a run with a later --end may have rendered further
                seen[r["i"]] = r

    if a.png:
        floyd_steinberg(np.zeros((2, 2), np.float32), 16)  # compile before the workers fork
    began = time.time()
    todo = [(a.film, w, h, vf, a.png, a.panel, folder, i, a.start + i) for i in range(count) if i not in seen]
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
        dst = os.path.join(folder, f"{i}.{ext}")
        before = [g for g in good if g < i]
        src = before[-1] if before else (good[0] if good else None)
        if src is not None and not os.path.exists(dst):
            shutil.copyfile(os.path.join(folder, f"{src}.{ext}"), dst + ".tmp")
            os.replace(dst + ".tmp", dst)
            filled += 1
    if len(seen) == count:
        write(os.path.join(base, "meta.json"), json.dumps({"title": a.title, "frameCount": count, "panel": a.panel,
                                                             "width": PANELS[a.panel][0], "height": PANELS[a.panel][1]}).encode())
    print(f"{film_id} {a.title}: {len(seen)}/{count} seconds done, {len(seen) - len(good)} blank, "
          f"{filled} filled this run, {time.time() - began:.0f}s")


if __name__ == "__main__":
    main()
