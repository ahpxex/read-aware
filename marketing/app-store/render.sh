#!/bin/sh
# render.sh <lang>...: draws the twelve App Store pictures of each language from
# captures/<lang>/ into out/<lang>/, and a contact sheet of each device to look
# them over. Needs Chrome and ImageMagick.
set -eu
cd "$(dirname "$0")"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
work="$(mktemp -d)"

# capture <lang> <picture> <width> <height>
capture() {
  "$chrome" --headless --disable-gpu --allow-file-access-from-files --hide-scrollbars \
    --user-data-dir="$work/$2" --force-device-scale-factor=1 --window-size="$3,$4" \
    --virtual-time-budget=5000 --screenshot="$PWD/out/$1/$2.png" "file://$PWD/picture.html#$1/$2" 2>/dev/null
}

for lang in "$@"; do
  mkdir -p "out/$lang"
  for name in read ask thread notes shelf night; do capture "$lang" "iphone-$name" 1320 2868 & done
  wait
  for name in read ask thread notes shelf night; do capture "$lang" "ipad-$name" 2064 2752 & done
  wait
  for device in iphone ipad; do
    set -- "$device" "out/$lang/$device"
    magick "$2-read.png" "$2-ask.png" "$2-thread.png" "$2-notes.png" "$2-shelf.png" "$2-night.png" \
      -bordercolor '#ddd' -border 20 -resize 600x +append "out/$lang/sheet-$1.png"
  done
  echo "Drew out/$lang"
done
rm -r "$work"
