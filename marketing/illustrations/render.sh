#!/bin/sh
# Draws every illustration from picture.html into the site's public files, where
# the READMEs take them from too. Needs Chrome, cwebp and ImageMagick.
set -eu
cd "$(dirname "$0")"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
public="../../apps/landing/public"
work="$(mktemp -d)"
mkdir -p "$public/illustrations"

# capture <scene>-<theme> <width> <height>
capture() {
  "$chrome" --headless --disable-gpu --allow-file-access-from-files --hide-scrollbars \
    --user-data-dir="$work/profile" --default-background-color=00000000 --window-size="$2,$3" \
    --virtual-time-budget=4000 --screenshot="$work/$1.png" "file://$PWD/picture.html#$1" 2>/dev/null
}

for theme in light dark; do
  capture "hero-$theme" 2738 910
  capture "hero-narrow-$theme" 1370 910
  capture "library-$theme" 1400 910
  for scene in reader memory plugins; do capture "$scene-$theme" 1800 1120; done
  capture "sync-$theme" 1800 960
  for scene in hero hero-narrow library reader memory plugins sync; do
    # Lossy WebP shifts the flat page colors, which shows on a page this pale.
    cwebp -quiet -near_lossless 60 -m 6 "$work/$scene-$theme.png" -o "$public/illustrations/$scene-$theme.webp"
  done
done
capture og-light 2738 1437
magick "$work/og-light.png" -background white -flatten -filter Lanczos -resize '1200x630!' -quality 90 "$public/og.jpg"
rm -r "$work"
echo "Drew the illustrations into apps/landing/public/illustrations, and og.jpg"
