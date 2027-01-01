#!/bin/sh
# Run from the repository root with librsvg installed.
set -eu
render() {
  rsvg-convert "$1" -o "$2"
  cp "$2" "$3"
}
render source/mark.svg source/icon.png icon.png
for svg in source/tweaks/*/icon.svg; do
  dir=${svg%/*}
  id=$(node -p "require('./$dir/package.json').id")
  render "$svg" "$dir/icon.png" "icons/$id.png"
done
