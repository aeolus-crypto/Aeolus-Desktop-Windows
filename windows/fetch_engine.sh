#!/usr/bin/env bash
# Gets the engine sources at the pinned commits, the Rust toolchain and the crates of the lock file.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/windows/engine-win.env"
WORK="$ROOT/windows/work"
STAMP="$( (cat "$ROOT/windows/engine-win.env" "$ROOT/windows/fetch_engine.sh"; echo "${AEOLUS_BUILD_TESTS:-}") | sha256sum | cut -c1-16)"
if [ "$(cat "$WORK/engine-lib/.complete" 2>/dev/null)" = "$STAMP" ]; then exit 0; fi
command -v rustup >/dev/null || { echo "rustup is missing. Install it from https://rustup.rs" >&2; exit 1; }

# The server allows no git clone, only archives. The git tree hash proves that every file is that of the commit.
source_at() {
  local DIR="$WORK/loki/$1" URL="$2" COMMIT="$3" TREE="$4" GOT
  if [ ! -e "$DIR" ]; then
    curl --proto '=https' --tlsv1.2 -fsSL --retry 3 --connect-timeout 30 -o "$WORK/$1.tar.gz" "$URL/archive/$COMMIT.tar.gz"
    mkdir "$DIR"
    tar -xzf "$WORK/$1.tar.gz" -C "$DIR" --strip-components=1 --no-same-owner
    git -C "$DIR" init -q
  fi
  git -C "$DIR" -c core.autocrlf=false -c core.excludesFile=/dev/null add -Af
  GOT="$(git -C "$DIR" write-tree)"
  [ "$GOT" = "$TREE" ] || { echo "$1: the files are not those of commit $COMMIT (tree $GOT)" >&2; exit 1; }
  echo "$1 $COMMIT, tree $GOT"
}
mkdir -p "$WORK/loki"
source_at zephyr-wallet-ffi "$FFI_URL" "$FFI_COMMIT" "$FFI_TREE"
source_at zephyr-wallet-rs "$WALLET_URL" "$WALLET_COMMIT" "$WALLET_TREE"
source_at zephyr-rs "$ZEPHYR_URL" "$ZEPHYR_COMMIT" "$ZEPHYR_TREE"

export RUSTUP_HOME="$WORK/rustup" CARGO_HOME="$WORK/cargo"
rustup toolchain install "$RUST_VERSION" --profile minimal --target "$RUST_TARGET" --no-self-update
cd "$WORK/loki/zephyr-wallet-ffi"
rustup run "$RUST_VERSION" cargo fetch --locked --target "$RUST_TARGET" --target x86_64-unknown-linux-gnu
if [ -n "${AEOLUS_BUILD_TESTS:-}" ]; then
  cd "$WORK/loki/zephyr-rs"
  rustup run "$RUST_VERSION" cargo fetch --locked --target "$RUST_TARGET" --target x86_64-unknown-linux-gnu
fi
