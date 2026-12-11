#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd)
version=$(cat "$root/.moon-version")
[[ $version =~ ^[A-Za-z0-9.+-]+$ && $version != . && $version != .. ]]
case "$(uname -sm)" in
  "Darwin arm64")
    target=darwin-aarch64
    compiler_sum=2f7c2a55efc04d699ac09421437615aced85bdd404561689cb7f465d597ce0b5
    ;;
  "Linux x86_64")
    target=linux-x86_64
    compiler_sum=bfc70b6806cc3f4bee8a15ef5ead4b74f152982801168cee663de4cc77d2d4ca
    ;;
  "Linux aarch64")
    target=linux-aarch64
    compiler_sum=ab5b837a6e6fdd2fdea86d096447070e397c5e1c962c9a132d54f57cfebe9883
    ;;
  *)
    printf 'Install MoonBit %s for your platform and set MOON_HOME.\n' "$version" >&2
    exit 1
    ;;
esac
core_sum=34512ac4ba2847b4c372424dd068baf82a862a7c103bedac259f5b977cff8b64
cache="$root/.cache/moon"
install="$cache/$version"
if [[ -x "$install/bin/moon" ]]; then
  printf '%s\n' "$install"
  exit 0
fi
mkdir -p "$cache"
scratch=$(mktemp -d "$cache/.install.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
if ! mkdir "$install.lock" 2>/dev/null; then
  printf 'MoonBit installation is already in progress.\n' >&2
  exit 1
fi
trap 'rmdir -- "$install.lock"; rm -rf -- "$scratch"' EXIT
if [[ -e "$install" ]]; then
  if [[ ! -x "$install/bin/moon" ]]; then
    printf 'Incomplete MoonBit installation at %s\n' "$install" >&2
    exit 1
  fi
  printf '%s\n' "$install"
  exit 0
fi
encoded=${version//+/%2B}
download=https://cli.moonbitlang.com
curl -fsSL --retry 3 -o "$scratch/compiler.tar.gz" "$download/binaries/$encoded/moonbit-$target.tar.gz"
curl -fsSL --retry 3 -o "$scratch/core.tar.gz" "$download/cores/core-$encoded.tar.gz"
(
  cd "$scratch"
  printf '%s  %s\n' "$compiler_sum" compiler.tar.gz "$core_sum" core.tar.gz > SHA256SUMS
  if command -v sha256sum >/dev/null; then
    sha256sum -c SHA256SUMS
  else
    shasum -a 256 -c SHA256SUMS
  fi
)
mkdir -p "$scratch/sdk/lib"
tar -xzf "$scratch/compiler.tar.gz" -C "$scratch/sdk"
tar -xzf "$scratch/core.tar.gz" -C "$scratch/sdk/lib"
chmod +x "$scratch/sdk"/bin/* "$scratch/sdk/bin/internal/tcc"
MOON_HOME="$scratch/sdk" PATH="$scratch/sdk/bin:$PATH" "$scratch/sdk/bin/moon" \
  -C "$scratch/sdk/lib/core" bundle --warn-list -a --all
mv "$scratch/sdk" "$install"
printf '%s\n' "$install"
