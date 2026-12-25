#!/bin/sh
# Draws hero-light.webp and hero-dark.webp from hero.html. Needs Chrome and cwebp.
set -eu
cd "$(dirname "$0")"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
work="$(mktemp -d)"
for theme in light dark; do
  "$chrome" --headless --disable-gpu --allow-file-access-from-files --hide-scrollbars \
    --user-data-dir="$work/profile" --default-background-color=00000000 --window-size=2738,910 \
    --screenshot="$work/$theme.png" "file://$PWD/hero.html#$theme" 2>/dev/null
  # Lossy WebP shifts the flat page colors, which shows on a page this pale.
  cwebp -quiet -near_lossless 60 -m 6 "$work/$theme.png" -o "hero-$theme.webp"
done
rm -r "$work"
echo "Drew hero-light.webp and hero-dark.webp"
