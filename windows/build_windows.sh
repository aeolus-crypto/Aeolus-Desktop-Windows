#!/usr/bin/env bash
# Cross-compiles aeolus-engine.exe and tor.exe for 64-bit Windows with MinGW-w64 in a pinned Ubuntu
# container. Runs on Linux or WSL with Docker, git and curl.
# BUILD_CA_BUNDLE=/path/ca.crt replaces the system CA list, for a TLS-intercepting proxy.
# Output: app/resources/bin-win/{aeolus-engine.exe,tor.exe,BUILDINFO}
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/windows/deps-win.env"
SRC="$ROOT/windows/work/sources"

if [ "${1:-}" != "--inside" ]; then
  export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git -C "$ROOT" log -1 --format=%ct 2>/dev/null || date +%s)}"
  # Git can't set file permissions on a Windows drive, so build in the Linux home folder and copy the result back.
  if [[ "$ROOT" == /mnt/[a-z]/* || "$(stat -f -c %T "$ROOT")" == v9fs ]]; then
    COPY="$HOME/.cache/aeolus-windows-build"
    echo "Building in $COPY"
    mkdir -p "$COPY"
    tar -C "$ROOT" --exclude=./.git --exclude=./app --exclude=./windows/work --exclude=./zephyr-engine/work -cf - . | tar -C "$COPY" -xf -
    bash "$COPY/windows/build_windows.sh"
    mkdir -p "$ROOT/app/resources/bin-win"
    cp "$COPY"/app/resources/bin-win/* "$ROOT/app/resources/bin-win/"
    exit
  fi
  CA="${BUILD_CA_BUNDLE:-/etc/ssl/certs/ca-certificates.crt}"
  [ -f "$CA" ] || { echo "$CA is missing. Install it with: sudo apt install ca-certificates" >&2; exit 1; }
  mkdir -p "$SRC"
  fetch() {  # <file> <sha256> <urls>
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
  fetch "$SODIUM_FILE" "$SODIUM_SHA256" "$SODIUM_URLS"
  fetch "$EXPAT_FILE" "$EXPAT_SHA256" "$EXPAT_URLS"
  fetch "$UNBOUND_FILE" "$UNBOUND_SHA256" "$UNBOUND_URLS"
  fetch "$ZEROMQ_FILE" "$ZEROMQ_SHA256" "$ZEROMQ_URLS"
  fetch "$BOOST_FILE" "$BOOST_SHA256" "$BOOST_URLS"
  fetch "$LIBEVENT_FILE" "$LIBEVENT_SHA256" "$LIBEVENT_URLS"
  fetch "$TOR_FILE" "$TOR_SHA256" "$TOR_URLS"
  fetch "$ZLIB_FILE" "$ZLIB_SHA256" "$ZLIB_URLS"
  ZIOS_BACKPORTS=1 "$ROOT/zephyr-engine/scripts/setup_tree.sh"
  cp "$CA" "$ROOT/windows/work/ca.crt"
  exec docker run --rm --network host -e http_proxy -e https_proxy -e HTTP_PROXY -e HTTPS_PROXY -e no_proxy \
    -e SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" ${EXTRA_DOCKER_ARGS:-} \
    -v "$ROOT:/src" -w /src "$WIN_BUILD_IMAGE" bash /src/windows/build_windows.sh --inside
fi

# From here on, inside the container.
export DEBIAN_FRONTEND=noninteractive LC_ALL=C TZ=UTC
SRC=/src/windows/work/sources
# The snapshot server needs HTTPS, and the bare image has no certificates of its own.
echo 'Acquire::https::CAInfo "/src/windows/work/ca.crt";' > /etc/apt/apt.conf.d/99ca
S="https://snapshot.ubuntu.com/ubuntu/$WIN_APT_SNAPSHOT"
rm -f /etc/apt/sources.list.d/ubuntu.sources
printf 'deb %s noble main universe\ndeb %s noble-updates main universe\ndeb %s noble-security main universe\n' "$S" "$S" "$S" > /etc/apt/sources.list
apt-get update -qq --error-on=any
apt-get install -y -qq --no-install-recommends build-essential cmake pkg-config git ca-certificates python3 \
  bzip2 xz-utils file autoconf automake libtool \
  mingw-w64 g++-mingw-w64-x86-64-posix gcc-mingw-w64-x86-64-posix binutils-mingw-w64-x86-64 >/dev/null
# std::thread / std::mutex need the posix threading model of MinGW-w64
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
# Raise DEPS_RECIPE when the dependency build steps below change, so the cached prefix is rebuilt.
DEPS_RECIPE=1
STAMP="$P/.complete-$( (cat /src/windows/deps-win.env; echo $DEPS_RECIPE) | sha256sum | cut -c1-16)"

unpack() {  # <file> -> prints the directory
  local D="$BLD/$(basename "$1" | sed -E 's/\.(orig\.)?tar\.(gz|bz2|xz)$//')"
  rm -rf "$D" && mkdir -p "$D" && tar -xf "$SRC/$1" -C "$D" --strip-components 1 --no-same-owner && echo "$D"
}
if [ ! -f "$STAMP" ]; then
  rm -rf "$P" "$BLD"; mkdir -p "$P" "$BLD"
  export CFLAGS="$HARD $MAP" CXXFLAGS="$HARD $MAP"
  echo "== openssl"
  D=$(unpack "$OPENSSL_FILE"); (cd "$D" && ./Configure mingw64 --cross-compile-prefix=$H- no-shared no-dso no-engine \
      no-tests no-docs no-ssl3 no-weak-ssl-ciphers no-apps --prefix="$P" --libdir=lib $CFLAGS >/dev/null &&
    make -j$NP build_libs >/dev/null && make install_dev >/dev/null)
  echo "== zlib"
  D=$(unpack "$ZLIB_FILE"); (cd "$D" && make -f win32/Makefile.gcc PREFIX=$H- CFLAGS="$CFLAGS" -j$NP libz.a >/dev/null &&
    mkdir -p "$P/include" "$P/lib" && cp zlib.h zconf.h "$P/include/" && cp libz.a "$P/lib/")
  echo "== libsodium"
  D=$(unpack "$SODIUM_FILE"); (cd "$D" && ./configure -q --host=$H --prefix="$P" --disable-shared --enable-static && make -j$NP >/dev/null && make install >/dev/null)
  echo "== expat"
  D=$(unpack "$EXPAT_FILE"); cmake -S "$D/expat" -B "$D/b" -DCMAKE_TOOLCHAIN_FILE=$TC -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$P" \
    -DCMAKE_INSTALL_LIBDIR=lib -DEXPAT_SHARED_LIBS=OFF -DEXPAT_BUILD_TOOLS=OFF -DEXPAT_BUILD_EXAMPLES=OFF \
    -DEXPAT_BUILD_TESTS=OFF -DEXPAT_BUILD_DOCS=OFF -DEXPAT_BUILD_FUZZERS=OFF -DEXPAT_MSVC_STATIC_CRT=OFF >/dev/null
  cmake --build "$D/b" -j$NP >/dev/null && cmake --install "$D/b" >/dev/null
  echo "== unbound"
  D=$(unpack "$UNBOUND_FILE"); (cd "$D" && ./configure -q --host=$H --prefix="$P" --disable-shared --enable-static \
      --with-libunbound-only --with-ssl="$P" --with-libexpat="$P" --with-libevent=no --without-pyunbound \
      --without-pythonmodule --disable-flto --disable-gost --sysconfdir=/etc && make -j$NP >/dev/null && make install >/dev/null)
  echo "== zeromq"
  D=$(unpack "$ZEROMQ_FILE"); (cd "$D" && ./configure -q --host=$H --prefix="$P" --disable-shared --enable-static \
      --without-libsodium --disable-curve --without-docs --disable-Werror && make -j$NP src/libzmq.la >/dev/null &&
    make install-libLTLIBRARIES install-includeHEADERS install-pkgconfigDATA >/dev/null)
  echo "== boost"
  D=$(unpack "$BOOST_FILE"); (cd "$D" && ./bootstrap.sh --without-icu \
      --with-libraries=chrono,date_time,filesystem,locale,program_options,regex,serialization,system,thread >/dev/null &&
    echo "using gcc : mingw : $H-g++ ;" > user-config.jam &&
    ./b2 -j$NP -d0 --user-config=user-config.jam toolset=gcc-mingw target-os=windows threadapi=win32 \
      address-model=64 architecture=x86 binary-format=pe abi=ms variant=release link=static runtime-link=static \
      threading=multi cxxstd=17 --layout=system boost.locale.icu=off boost.locale.iconv=off boost.locale.winapi=on \
      cxxflags="$CXXFLAGS" cflags="$CFLAGS" --prefix="$P" install)
  # zephyr's CMake asks FindBoost for the win32 thread library by its tagged name
  [ -f "$P/lib/libboost_thread_win32.a" ] || cp "$P/lib/libboost_thread.a" "$P/lib/libboost_thread_win32.a"
  echo "== libevent"
  D=$(unpack "$LIBEVENT_FILE"); (cd "$D" && ./configure -q --host=$H --prefix="$P" --disable-shared --enable-static \
      --disable-openssl --disable-libevent-regress --disable-samples --disable-debug-mode && make -j$NP >/dev/null && make install >/dev/null)
  unset CFLAGS CXXFLAGS
  rm -f "$P"/lib/*.la; rm -rf "$BLD"; touch "$STAMP"
fi
echo "== static dependencies (Windows x64): OpenSSL $OPENSSL_VERSION, libsodium $SODIUM_VERSION, unbound $UNBOUND_VERSION, expat $EXPAT_VERSION, zeromq $ZEROMQ_VERSION, Boost $BOOST_VERSION, libevent $LIBEVENT_VERSION, zlib $ZLIB_VERSION"

export CMAKE_POLICY_VERSION_MINIMUM=3.5
DEPS_ARGS=(-DCMAKE_TOOLCHAIN_FILE=$TC -DCMAKE_PREFIX_PATH="$P" -DOPENSSL_ROOT_DIR="$P" -DOPENSSL_USE_STATIC_LIBS=ON
  -DBOOST_ROOT="$P" -DBoost_NO_SYSTEM_PATHS=ON -DBoost_USE_STATIC_LIBS=ON -DBoost_NO_BOOST_CMAKE=ON)
ZB=/src/zephyr-engine/work/build/zephyr-win64
echo "== zephyr wallet libraries"
cmake -S /src/zephyr-engine/work/zephyr -B $ZB -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTS=OFF -DUSE_CCACHE=OFF \
  -DUSE_DEVICE_TREZOR=OFF -DBUILD_DOCUMENTATION=OFF -DUSE_READLINE=OFF -DSTATIC=ON -DMANUAL_SUBMODULES=ON "${DEPS_ARGS[@]}" \
  -DARCH=x86-64 -DBUILD_TAG=win-x64 -DCMAKE_C_FLAGS="-DFORCE_USE_HEAP=1 $MAP" -DCMAKE_CXX_FLAGS="$MAP" >/dev/null
make -C $ZB -j$NP wallet cryptonote_protocol >/dev/null
EB=/src/windows/work/engine-build
. /src/zephyr-engine/pins.env
SOURCES="zephyr $ZEPHYR_TAG ${ZEPHYR_SHA:0:12}, zephyr-cpp ${ZEPHYR_CPP_SHA:0:12}, backports on, desktop Windows-x86_64"
echo "== aeolus-engine.exe"
cmake -S /src/engine -B $EB -DCMAKE_BUILD_TYPE=Release -DZEPHYR_CPP=/src/zephyr-engine/work/zephyr-cpp \
  -DZEPHYR_SRC=/src/zephyr-engine/work/zephyr -DZEPHYR_BUILD=$ZB -DZIOS_SOURCES="$SOURCES" \
  -DAEOLUS_STATIC_DEPS=ON "${DEPS_ARGS[@]}" -DCMAKE_C_FLAGS="$MAP" -DCMAKE_CXX_FLAGS="$MAP" >/dev/null
cmake --build $EB -j$NP >/dev/null

echo "== tor.exe"
rm -rf /tmp/tor && mkdir /tmp/tor && tar -xzf "$SRC/$TOR_FILE" -C /tmp/tor --strip-components=1 --no-same-owner
(cd /tmp/tor && CFLAGS="-O2 $MAP" LDFLAGS="-static" LIBS="-lcrypt32 -lws2_32 -liphlpapi -lshlwapi -lbcrypt" ./configure -q --host=$H \
   --disable-asciidoc --disable-manpage --disable-html-manual --disable-unittests --disable-lzma --disable-zstd \
   --disable-module-relay --disable-module-dirauth --disable-tool-name-check \
   --enable-static-openssl --with-openssl-dir="$P" --enable-static-libevent --with-libevent-dir="$P" \
   --enable-static-zlib --with-zlib-dir="$P" >/dev/null &&
 make -j$NP src/app/tor.exe >/dev/null)

BIN=/src/app/resources/bin-win; rm -rf $BIN; mkdir -p $BIN
install -m 0755 $EB/aeolus-engine.exe $BIN/aeolus-engine.exe; $H-strip --strip-all $BIN/aeolus-engine.exe
install -m 0755 /tmp/tor/src/app/tor.exe $BIN/tor.exe; $H-strip --strip-all $BIN/tor.exe
# Only Windows' own DLLs may be imported.
for B in $BIN/aeolus-engine.exe $BIN/tor.exe; do
  BAD=$($H-objdump -p $B | awk '/DLL Name:/{print tolower($3)}' | grep -Ev '^(kernel32|user32|advapi32|ws2_32|mswsock|iphlpapi|crypt32|bcrypt|shell32|ole32|oleaut32|shlwapi|msvcrt|ucrtbase|api-ms-win-.*|gdi32|rpcrt4|userenv|psapi|secur32|dnsapi|ntdll|setupapi|hid|wer)\.dll$' || true)
  [ -z "$BAD" ] || { echo "ERROR: $B imports non-system DLLs: $BAD" >&2; exit 1; }
done
{
  echo "built-from: $(git -C /src rev-parse HEAD 2>/dev/null || echo unknown)"
  echo "image: $WIN_BUILD_IMAGE"; echo "apt-snapshot: $WIN_APT_SNAPSHOT"; echo "source-date-epoch: $SOURCE_DATE_EPOCH"
  echo "toolchain: $($H-g++ --version | head -1)"
  echo "openssl $OPENSSL_VERSION, libsodium $SODIUM_VERSION, unbound $UNBOUND_VERSION, expat $EXPAT_VERSION, zeromq $ZEROMQ_VERSION, boost $BOOST_VERSION, libevent $LIBEVENT_VERSION, zlib $ZLIB_VERSION, tor $TOR_VERSION"
  (cd $BIN && find . -type f ! -name BUILDINFO | LC_ALL=C sort | xargs sha256sum)
} > $BIN/BUILDINFO
touch -h -d "@$SOURCE_DATE_EPOCH" $BIN/* $BIN
chown -R "$(stat -c %u:%g /src)" $BIN $EB $ZB $P 2>/dev/null || true
echo "== imports:"; for B in $BIN/*.exe; do echo "$B: $($H-objdump -p $B | awk '/DLL Name:/{printf "%s ", $3}')"; done
echo "== PE security flags:"; for B in $BIN/*.exe; do echo "$B: $($H-objdump -p $B | grep -E '^DllCharacteristics' )"; done
cat $BIN/BUILDINFO
