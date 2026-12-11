#!/usr/bin/env bash
set -euo pipefail

output=${1:?Usage: rebuild-aac-wasm.sh OUTPUT}
wrapper=826e2d079e744697a2cfcde406db7ffd894447af
faad=e8e76f0a44db45aed773a3f62fe35a63c867a738
version=2.11.4
revision=8dc91db45bf96c174531006839472a3924d105aa

[[ $(emcc --version) == *"4.0.7-git ($revision)"* ]] || {
  printf 'Use the official Emscripten 4.0.7 SDK.\n' >&2
  exit 1
}

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
mkdir -p "$scratch/wrapper/src/aac/src" "$scratch/wrapper/modules/faad2" "$scratch/build"

upstream=https://raw.githubusercontent.com/eshaz/wasm-audio-decoders/$wrapper
for file in Makefile src/aac/src/{aac_decoder.c,aac_decoder.h,emscripten-pre.js,emscripten-post.js}; do
  curl -fsSL --retry 2 "$upstream/$file" -o "$scratch/wrapper/$file"
done
curl -fsSL --retry 2 "$upstream/build.js" -o "$scratch/build/build.mjs"
curl -fsSL --retry 2 "https://codeload.github.com/knik0/faad2/tar.gz/$faad" |
  tar -xz --strip-components 1 -C "$scratch/wrapper/modules/faad2"

python3 - "$scratch/wrapper/Makefile" "$version" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
makefile = path.read_text()
before = """PACKAGE_VERSION='"2.11.2"'"""
after = f"""PACKAGE_VERSION='"{sys.argv[2]}"'"""
if makefile.count(before) != 1:
    raise SystemExit("Unexpected FAAD2 version in the upstream Makefile")
path.write_text(makefile.replace(before, after))
PY

(
  cd "$scratch/build"
  export npm_config_cache="$scratch/npm-cache" npm_config_devdir="$scratch/node-headers"
  npm install --no-audit --no-fund --ignore-scripts --save-exact \
    simple-yenc@1.0.4 node-zopfli@2.1.4 @rollup/plugin-node-resolve@16.0.3 rollup@4.62.4 terser@5.49.2
  npm rebuild node-zopfli
)
(
  cd "$scratch/wrapper"
  make src/aac/src/EmscriptenWasm.tmp.js
  node ../build/build.mjs src/aac/ EmscriptenWasm 352
)
cp "$scratch/wrapper/src/aac/src/EmscriptenWasm.js" "$output"
