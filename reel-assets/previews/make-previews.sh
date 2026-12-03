#!/usr/bin/env bash
# Builds the Reel Studio effect previews into the frontend's static folder (served as /reel-previews/...):
# one short loop per transition (the real ffmpeg xfade filter between two sample shots), a still frame for zoom and
# graphic previews, and the sound pack. Re-run when TRANSITIONS or the sound pack changes.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:-$here/../../../frontend/public/reel-previews}"
mkdir -p "$out/sfx"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
ff() { ffmpeg -nostdin -hide_banner -loglevel error -y "$@"; }
font="$(fc-match -f '%{file}' 'DejaVu Sans:bold' 2>/dev/null || true)"
shot() { # $1 = name, $2 = background, $3 = letter
  local text=""
  [ -n "$font" ] && text=",drawtext=fontfile=$font:text=$3:fontsize=220:fontcolor=white@0.9:x=(w-tw)/2:y=(h-th)/2"
  ff -f lavfi -i "gradients=s=360x640:c0=$2:c1=0x111111:speed=0.02:d=1.6:r=30$text" -t 1.6 -pix_fmt yuv420p "$tmp/$1.mp4" 2>/dev/null \
    || ff -f lavfi -i "color=c=$2:s=360x640:d=1.6:r=30$text" -pix_fmt yuv420p "$tmp/$1.mp4"
}
shot a 0x9C7434 A
shot b 0x1D4ED8 B
for t in fade dissolve fadeblack fadewhite wipeleft wiperight wipeup wipedown slideleft slideright slideup slidedown smoothleft smoothright circleopen circleclose zoomin radial hblur pixelize diagtl diagbr hlslice hrslice revealleft revealright revealup revealdown vdwind hrwind; do
  ff -i "$tmp/a.mp4" -i "$tmp/b.mp4" -filter_complex "[0:v][1:v]xfade=transition=$t:duration=0.6:offset=0.9,format=yuv420p" \
    -an -c:v libx264 -crf 30 -preset veryfast -movflags +faststart "$out/$t.mp4"
done
# Studio transitions (burn, page turn, spin…) come from the browser renderer the reel itself uses.
(cd "$here/../.." && npx tsx reel-assets/previews/make-studio-previews.ts "$tmp/a.mp4" "$tmp/b.mp4" "$out")
ff -i "$tmp/a.mp4" -frames:v 1 -vf scale=540:960 -q:v 4 "$out/frame.jpg"
cp "$here/../sfx/"*.wav "$out/sfx/"
ls -la "$out" | tail -n +2
