#!/usr/bin/env bash
# Regenerates the renderer fixtures the way ingest/vsmp-add writes frames (gray, mjpeg, < 740,000 bytes).
# Sources: scikit-image sample images upscaled to 1872x1404 grayscale (_n3 = with synthetic grain).
set -euo pipefail
src=${1:?usage: make.sh DIR_WITH_SAMPLE_PNGS}
cd "$(dirname "$0")"
enc() { # enc INPUT FILTER OUTPUT
  local q=2
  ffmpeg -v error -y -i "$1" -vf "$2,format=gray" -q:v $q "$3"
  while [ "$(wc -c < "$3")" -ge 740000 ]; do
    q=$((q + 1))
    [ $q -le 31 ] || { echo "can't get $3 under 740000 bytes" >&2; exit 1; }
    ffmpeg -v error -y -i "$1" -vf "$2,format=gray" -q:v $q "$3"
  done
}
enc "$src/astronaut_n0.png" null clean.jpg
enc "$src/coffee_n3.png" null grainy.jpg
# pad in RGB: ffmpeg pads gray frames with 16, not 0 (as ingest/vsmp-add does)
enc "$src/chelsea_n0.png" "scale=1872:783,format=rgb24,pad=1872:1404:-1:-1:black" letterbox.jpg
ls -l *.jpg
