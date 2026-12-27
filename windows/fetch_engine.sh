#!/usr/bin/env bash
# Gets the engine sources at the pinned commits, the Rust toolchain and the crates of the lock file.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/windows/engine-win.env"
WORK="$ROOT/windows/work"
STAMP="$(cat "$ROOT/windows/engine-win.env" "$ROOT/windows/fetch_engine.sh" | sha256sum | cut -c1-16)"
if [ "$(cat "$WORK/engine-lib/.complete" 2>/dev/null)" = "$STAMP" ]; then exit 0; fi
command -v rustup >/dev/null || { echo "rustup is missing. Install it from https://rustup.rs" >&2; exit 1; }

source_at() {
  local DIR="$WORK/loki/$1" URL="$2" TAG="$3" COMMIT="$4"
  if [ "$(git -C "$DIR" rev-parse HEAD 2>/dev/null)" != "$COMMIT" ]; then
    [ ! -e "$DIR" ] || { echo "$DIR is not at $COMMIT, move it away" >&2; exit 1; }
    git -c advice.detachedHead=false clone -q --depth 1 --branch "$TAG" "$URL" "$DIR"
  fi
  [ "$(git -C "$DIR" rev-parse HEAD)" = "$COMMIT" ] || { echo "$1 $TAG is not commit $COMMIT" >&2; exit 1; }
  [ -z "$(git -C "$DIR" status --porcelain)" ] || { echo "$1 has local changes" >&2; exit 1; }
}
mkdir -p "$WORK/loki"
source_at zephyr-wallet-ffi "$FFI_URL" "$FFI_TAG" "$FFI_COMMIT"
source_at zephyr-wallet-rs "$WALLET_URL" "$WALLET_TAG" "$WALLET_COMMIT"
source_at zephyr-rs "$ZEPHYR_URL" "$ZEPHYR_TAG" "$ZEPHYR_COMMIT"

export RUSTUP_HOME="$WORK/rustup" CARGO_HOME="$WORK/cargo"
rustup toolchain install "$RUST_VERSION" --profile minimal --target "$RUST_TARGET" --no-self-update
cd "$WORK/loki/zephyr-wallet-ffi"
rustup run "$RUST_VERSION" cargo fetch --locked --target "$RUST_TARGET" --target x86_64-unknown-linux-gnu
