#!/bin/sh
# Draws the illustrations of the languages named (all when none is) from
# picture.html and the captured screens into the site's public files, where the
# READMEs take them from too. SCENES="hero reader" draws only those. Needs
# Chrome, cwebp and ImageMagick.
set -eu
cd "$(dirname "$0")"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
public="../../apps/landing/public"
raw="${READAWARE_PICTURES_DIR:-$HOME/Documents/readaware-illustrations}/raw"
scenes="${SCENES:-hero hero-narrow library reader memory plugins sync}"
work="$(mktemp -d)"

size() {
  case "$1" in
    hero) echo 2738 910 ;;
    hero-narrow) echo 1370 910 ;;
    library) echo 1400 910 ;;
    sync) echo 1800 960 ;;
    og) echo 2738 1437 ;;
    *) echo 1800 1120 ;;
  esac
}
# capture <language> <scene> <theme>
capture() {
  "$chrome" --headless --disable-gpu --allow-file-access-from-files --hide-scrollbars \
    --user-data-dir="$work/profile" --default-background-color=00000000 --window-size="$(size "$2" | tr ' ' ,)" \
    --virtual-time-budget=4000 --screenshot="$work/$2-$3.png" \
    "file://$PWD/picture.html?screens=file://$raw/$1#$2-$3" 2>/dev/null
}

for language in ${*:-en zh-Hans zh-Hant ja ko fr de es it pt-BR ru}; do
  # The site's own names for the languages.
  site="$(echo "$language" | sed 's/^zh-Hans$/zh/' | tr '[:upper:]' '[:lower:]')"
  mkdir -p "$public/illustrations/$site"
  for scene in $scenes; do
    # Only the pages about a subject show the shelf alone, and only these languages have them.
    case "$scene $language" in library\ en|library\ zh-Hans|library\ zh-Hant|library\ ja) ;; library*) continue ;; esac
    for theme in light dark; do
      capture "$language" "$scene" "$theme"
      # The pages in it stand in a frame, on nothing: a shift of a flat color too small to see is no matter.
      cwebp -quiet -q 88 -sharp_yuv -alpha_q 100 -m 6 "$work/$scene-$theme.png" -o "$public/illustrations/$site/$scene-$theme.webp"
    done
  done
  echo "Drew $scenes into apps/landing/public/illustrations/$site"
  if [ "$language" = en ]; then
    capture en og light
    magick "$work/og-light.png" -background white -flatten -filter Lanczos -resize '1200x630!' -quality 90 "$public/og.jpg"
  fi
done
rm -r "$work"
