#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/windows/deps-win.env"
. "$ROOT/windows/engine-win.env"
SRC="$ROOT/windows/work/sources"

if [ "${1:-}" != "--inside" ]; then
  export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git -C "$ROOT" log -1 --format=%ct 2>/dev/null || date +%s)}"
  if [[ "$ROOT" == /mnt/[a-z]/* || "$(stat -f -c %T "$ROOT")" == v9fs ]]; then
    COPY="$HOME/.cache/aeolus-windows-build"
    echo "Building in $COPY"
    mkdir -p "$COPY"
    tar -C "$ROOT" --exclude=./.git --exclude=./app --exclude=./windows/work -cf - . | tar -C "$COPY" -xf -
    bash "$COPY/windows/build_windows.sh"
    mkdir -p "$ROOT/app/resources/bin-win"
    cp "$COPY"/app/resources/bin-win/* "$ROOT/app/resources/bin-win/"
    exit
  fi
  CA="${BUILD_CA_BUNDLE:-/etc/ssl/certs/ca-certificates.crt}"
  [ -f "$CA" ] || { echo "$CA is missing. Install it with: sudo apt install ca-certificates" >&2; exit 1; }
  mkdir -p "$SRC"
  fetch() {
    local FILE="$1" SHA="$2" URLS="$3" U
    if [ -f "$SRC/$FILE" ] && echo "$SHA  $SRC/$FILE" | sha256sum -c --quiet - 2>/dev/null; then return 0; fi
    for U in $URLS; do
      echo "fetch $U"
      curl --proto '=https' --tlsv1.2 -fL --retry 3 --connect-timeout 30 -o "$SRC/$FILE.part" "$U" || continue
      if echo "$SHA  $SRC/$FILE.part" | sha256sum -c --quiet - 2>/dev/null; then mv "$SRC/$FILE.part" "$SRC/$FILE"; return 0; fi
      echo "sha256 MISMATCH for $U" >&2
    done
    echo "could not fetch $FILE with sha256 $SHA" >&2; exit 1
  }
  fetch "$OPENSSL_FILE" "$OPENSSL_SHA256" "$OPENSSL_URLS"
  fetch "$LIBEVENT_FILE" "$LIBEVENT_SHA256" "$LIBEVENT_URLS"
  fetch "$TOR_FILE" "$TOR_SHA256" "$TOR_URLS"
  fetch "$ZLIB_FILE" "$ZLIB_SHA256" "$ZLIB_URLS"
  bash "$ROOT/windows/fetch_engine.sh"
  cp "$CA" "$ROOT/windows/work/ca.crt"
  exec docker run --rm --network host -e http_proxy -e https_proxy -e HTTP_PROXY -e HTTPS_PROXY -e no_proxy \
    -e SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" -e AEOLUS_BUILD_TESTS ${EXTRA_DOCKER_ARGS:-} \
    -v "$ROOT:/src" -w /src "$WIN_BUILD_IMAGE" bash /src/windows/build_windows.sh --inside
fi

export DEBIAN_FRONTEND=noninteractive LC_ALL=C TZ=UTC
SRC=/src/windows/work/sources
echo 'Acquire::https::CAInfo "/src/windows/work/ca.crt";' > /etc/apt/apt.conf.d/99ca
S="https://snapshot.ubuntu.com/ubuntu/$WIN_APT_SNAPSHOT"
rm -f /etc/apt/sources.list.d/ubuntu.sources
printf 'deb %s noble main universe\ndeb %s noble-updates main universe\ndeb %s noble-security main universe\n' "$S" "$S" "$S" > /etc/apt/sources.list
apt-get update -qq --error-on=any
apt-get install -y -qq --no-install-recommends build-essential cmake pkg-config git ca-certificates python3 \
  bzip2 xz-utils file autoconf automake libtool \
  mingw-w64 g++-mingw-w64-x86-64-posix gcc-mingw-w64-x86-64-posix binutils-mingw-w64-x86-64 >/dev/null
update-alternatives --set x86_64-w64-mingw32-gcc /usr/bin/x86_64-w64-mingw32-gcc-posix >/dev/null
update-alternatives --set x86_64-w64-mingw32-g++ /usr/bin/x86_64-w64-mingw32-g++-posix >/dev/null

H=x86_64-w64-mingw32
NP=$(nproc)
P=/src/windows/work/prefix
BLD=/tmp/deps
MAP="-ffile-prefix-map=/src=. -ffile-prefix-map=$BLD=deps -ffile-prefix-map=/tmp=tmp"
HARD="-O2 -fstack-protector-strong -D_FORTIFY_SOURCE=2"
TC=/src/windows/mingw64.cmake
export PKG_CONFIG_LIBDIR="$P/lib/pkgconfig" PKG_CONFIG_PATH=""
# raise DEPS_RECIPE when the steps below change
DEPS_RECIPE=1
STAMP="$P/.complete-$( (cat /src/windows/deps-win.env; echo $DEPS_RECIPE) | sha256sum | cut -c1-16)"

unpack() {
  local D="$BLD/$(basename "$1" | sed -E 's/\.(orig\.)?tar\.(gz|bz2|xz)$//')"
  rm -rf "$D" && mkdir -p "$D" && tar -xf "$SRC/$1" -C "$D" --strip-components 1 --no-same-owner && echo "$D"
}
if [ ! -f "$STAMP" ] && [ ! -f "/src/windows/work/tor/$(basename "$STAMP")" ]; then
  rm -rf "$P" "$BLD"; mkdir -p "$P" "$BLD"
  export CFLAGS="$HARD $MAP" CXXFLAGS="$HARD $MAP"
  echo "== openssl"
  D=$(unpack "$OPENSSL_FILE"); (cd "$D" && ./Configure mingw64 --cross-compile-prefix=$H- no-shared no-dso no-engine \
      no-tests no-docs no-ssl3 no-weak-ssl-ciphers no-apps --prefix="$P" --libdir=lib $CFLAGS >/dev/null &&
    make -j$NP build_libs >/dev/null && make install_dev >/dev/null)
  echo "== zlib"
  D=$(unpack "$ZLIB_FILE"); (cd "$D" && make -f win32/Makefile.gcc PREFIX=$H- CFLAGS="$CFLAGS" -j$NP libz.a >/dev/null &&
    mkdir -p "$P/include" "$P/lib" && cp zlib.h zconf.h "$P/include/" && cp libz.a "$P/lib/")
  echo "== libevent"
  D=$(unpack "$LIBEVENT_FILE"); (cd "$D" && ./configure -q --host=$H --prefix="$P" --disable-shared --enable-static \
      --disable-openssl --disable-libevent-regress --disable-samples --disable-debug-mode && make -j$NP >/dev/null && make install >/dev/null)
  unset CFLAGS CXXFLAGS
  rm -f "$P"/lib/*.la; rm -rf "$BLD"; touch "$STAMP"
fi

LIB=/src/windows/work/engine-lib
ENGINE_STAMP="$( (cat /src/windows/engine-win.env /src/windows/fetch_engine.sh; echo "${AEOLUS_BUILD_TESTS:-}") | sha256sum | cut -c1-16)"
if [ "$(cat $LIB/.complete 2>/dev/null)" != "$ENGINE_STAMP" ]; then
  echo "== engine library"
  export RUSTUP_HOME=/src/windows/work/rustup CARGO_HOME=/src/windows/work/cargo
  RUST="$RUSTUP_HOME/toolchains/$RUST_VERSION-x86_64-unknown-linux-gnu/bin"
  export RUSTFLAGS="--remap-path-prefix=/src/windows/work=. --remap-path-prefix=/tmp=tmp" CARGO_TARGET_DIR=/tmp/engine-target
  (cd /src/windows/work/loki/zephyr-wallet-ffi &&
    PATH="$RUST:$PATH" CFLAGS="$MAP" \
    cargo build --release --locked --offline --no-default-features -p zephyr-wallet-ffi --target "$RUST_TARGET")
  mkdir -p "$LIB"; rm -f "$LIB/.complete"
  cp "/tmp/engine-target/$RUST_TARGET/release/libzephyr_wallet_ffi.a" "$LIB/"
  cmp /src/windows/work/loki/zephyr-wallet-ffi/include/zephyr_wallet_ffi.h /src/engine/third_party/zephyr_wallet_ffi.h
  if [ -n "${AEOLUS_BUILD_TESTS:-}" ]; then
    # a private test chain, no proof of work
    (cd /src/windows/work/loki/zephyr-rs && PATH="$RUST:$PATH" CFLAGS="$MAP" \
      cargo build --release --locked --offline --no-default-features --features std -p zephyr-node --target "$RUST_TARGET")
    cp "/tmp/engine-target/$RUST_TARGET/release/zephyrd-rs.exe" "$LIB/"
  fi
  "$RUST/rustc" --version > "$LIB/rustc"
  echo "$ENGINE_STAMP" > "$LIB/.complete"
fi
helper() {   # <build folder> [cmake options]
  local B="$1"; shift
  cmake -S /src/engine -B "$B" -DCMAKE_TOOLCHAIN_FILE=$TC -DCMAKE_BUILD_TYPE=Release -DZEPHYR_FFI_LIB="$LIB/libzephyr_wallet_ffi.a" \
    -DCMAKE_CXX_FLAGS="$MAP" "$@" >/dev/null
  cmake --build "$B" -j$NP
}
echo "== aeolus-engine.exe"
EB=/tmp/engine-build
helper $EB

if [ -n "${AEOLUS_BUILD_TESTS:-}" ]; then
  echo "== test programs"
  T=/src/windows/work/test
  mkdir -p "$T"
  helper /tmp/engine-stagenet -DAEOLUS_TEST_STAGENET=ON
  cp /tmp/engine-stagenet/aeolus-engine.exe "$T/aeolus-engine-stagenet.exe"
  cp "$LIB/zephyrd-rs.exe" "$T/"
  $H-gcc -O2 -Wall -Werror $MAP -I/src/engine/third_party /src/windows/tests/ffi_lines.c $LIB/libzephyr_wallet_ffi.a -static -Wl,--dynamicbase -Wl,--nxcompat -Wl,--high-entropy-va \
    -lkernel32 -lntdll -luserenv -lws2_32 -ldbghelp -lbcrypt -ladvapi32 -lcrypt32 -o "$T/ffi-lines.exe"
fi

TOR_OUT=/src/windows/work/tor
TOR_STAMP="$(basename "$STAMP")"
if [ ! -f "$TOR_OUT/$TOR_STAMP" ]; then
  echo "== tor.exe"
  rm -rf /tmp/tor && mkdir /tmp/tor && tar -xzf "$SRC/$TOR_FILE" -C /tmp/tor --strip-components=1 --no-same-owner
  (cd /tmp/tor && CFLAGS="-O2 $MAP" LDFLAGS="-static" LIBS="-lcrypt32 -lws2_32 -liphlpapi -lshlwapi -lbcrypt" ./configure -q --host=$H \
     --disable-asciidoc --disable-manpage --disable-html-manual --disable-unittests --disable-lzma --disable-zstd \
     --disable-module-relay --disable-module-dirauth --disable-tool-name-check \
     --enable-static-openssl --with-openssl-dir="$P" --enable-static-libevent --with-libevent-dir="$P" \
     --enable-static-zlib --with-zlib-dir="$P" >/dev/null &&
   make -j$NP src/app/tor.exe >/dev/null)
  mkdir -p "$TOR_OUT"; cp /tmp/tor/src/app/tor.exe "$TOR_OUT/"; touch "$TOR_OUT/$TOR_STAMP"
fi

BIN=/src/app/resources/bin-win; rm -rf $BIN; mkdir -p $BIN
install -m 0755 $EB/aeolus-engine.exe $BIN/aeolus-engine.exe; $H-strip --strip-all $BIN/aeolus-engine.exe
install -m 0755 $TOR_OUT/tor.exe $BIN/tor.exe; $H-strip --strip-all $BIN/tor.exe
for B in $BIN/*.exe; do
  BAD=$($H-objdump -p $B | awk '/DLL Name:/{print tolower($3)}' | grep -Ev '^(kernel32|user32|advapi32|ws2_32|mswsock|iphlpapi|crypt32|bcrypt|bcryptprimitives|shell32|ole32|oleaut32|shlwapi|msvcrt|ucrtbase|api-ms-win-.*|gdi32|rpcrt4|userenv|psapi|secur32|dnsapi|ntdll|setupapi|hid|wer)\.dll$' || true)
  [ -z "$BAD" ] || { echo "ERROR: $B imports non-system DLLs: $BAD" >&2; exit 1; }
done
{
  echo "built-from: $(git -C /src rev-parse HEAD 2>/dev/null || echo unknown)"
  echo "image: $WIN_BUILD_IMAGE"; echo "apt-snapshot: $WIN_APT_SNAPSHOT"; echo "source-date-epoch: $SOURCE_DATE_EPOCH"
  echo "toolchain: $($H-g++ --version | head -1)"
  echo "engine $ENGINE_VERSION: zephyr-wallet-ffi $FFI_COMMIT, zephyr-wallet-rs $WALLET_COMMIT, zephyr-rs $ZEPHYR_COMMIT, $(cat $LIB/rustc)"
  echo "openssl $OPENSSL_VERSION, libevent $LIBEVENT_VERSION, zlib $ZLIB_VERSION, tor $TOR_VERSION"
  (cd $BIN && find . -type f ! -name BUILDINFO | LC_ALL=C sort | xargs sha256sum)
} > $BIN/BUILDINFO
touch -h -d "@$SOURCE_DATE_EPOCH" $BIN/* $BIN
chown -R "$(stat -c %u:%g /src)" $BIN /src/windows/work 2>/dev/null || true
echo "== imports:"; for B in $BIN/*.exe; do echo "$B: $($H-objdump -p $B | awk '/DLL Name:/{printf "%s ", $3}')"; done
echo "== PE security flags:"; for B in $BIN/*.exe; do echo "$B: $($H-objdump -p $B | grep -E '^DllCharacteristics' )"; done
cat $BIN/BUILDINFO
