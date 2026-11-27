#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ZSIGN_REPO="${ZSIGN_REPO:-$ROOT/../zsign}"

if [[ ! -d "$ZSIGN_REPO/src" ]]; then
  echo "zsign source not found at: $ZSIGN_REPO" >&2
  echo "Set ZSIGN_REPO=/path/to/zsign and retry." >&2
  exit 1
fi

OS="$(uname -s)"
ARCH="$(uname -m)"
JOBS="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)"

case "$OS-$ARCH" in
  Darwin-arm64)
    KEY="darwin-arm64"
    BUILD_DIR="$ZSIGN_REPO/build/macos"
    OPENSSL_PREFIX="$(brew --prefix openssl@3 2>/dev/null || brew --prefix openssl@4 2>/dev/null || true)"
    if [[ -z "$OPENSSL_PREFIX" ]]; then
      echo "OpenSSL not found. Install it first: brew install pkg-config openssl@3" >&2
      exit 1
    fi
    OPENSSL_INCLUDE="-I$OPENSSL_PREFIX/include"
    OPENSSL_LIB="$OPENSSL_PREFIX/lib/libssl.a $OPENSSL_PREFIX/lib/libcrypto.a"
    ;;
  Darwin-x86_64)
    KEY="darwin-x64"
    BUILD_DIR="$ZSIGN_REPO/build/macos"
    OPENSSL_PREFIX="$(brew --prefix openssl@3 2>/dev/null || brew --prefix openssl@4 2>/dev/null || true)"
    if [[ -z "$OPENSSL_PREFIX" ]]; then
      echo "OpenSSL not found. Install it first: brew install pkg-config openssl@3" >&2
      exit 1
    fi
    OPENSSL_INCLUDE="-I$OPENSSL_PREFIX/include"
    OPENSSL_LIB="$OPENSSL_PREFIX/lib/libssl.a $OPENSSL_PREFIX/lib/libcrypto.a"
    ;;
  Linux-x86_64)
    KEY="linux-x64"
    BUILD_DIR="$ZSIGN_REPO/build/linux"
    OPENSSL_INCLUDE="$(pkg-config --cflags openssl)"
    LIBDIR="$(pkg-config --variable=libdir openssl)"
    if [[ -f "$LIBDIR/libssl.a" && -f "$LIBDIR/libcrypto.a" ]]; then
      OPENSSL_LIB="$LIBDIR/libssl.a $LIBDIR/libcrypto.a -ldl -pthread -lz"
    else
      OPENSSL_LIB="$(pkg-config --libs openssl) -ldl -pthread"
    fi
    ;;
  Linux-aarch64)
    KEY="linux-arm64"
    BUILD_DIR="$ZSIGN_REPO/build/linux"
    OPENSSL_INCLUDE="$(pkg-config --cflags openssl)"
    LIBDIR="$(pkg-config --variable=libdir openssl)"
    if [[ -f "$LIBDIR/libssl.a" && -f "$LIBDIR/libcrypto.a" ]]; then
      OPENSSL_LIB="$LIBDIR/libssl.a $LIBDIR/libcrypto.a -ldl -pthread -lz"
    else
      OPENSSL_LIB="$(pkg-config --libs openssl) -ldl -pthread"
    fi
    ;;
  *)
    echo "Unsupported platform: $OS-$ARCH. On Windows use the Visual Studio solution." >&2
    exit 1
    ;;
esac

echo "Building zsign for $KEY from $ZSIGN_REPO"
cd "$BUILD_DIR"
make clean
make -j"$JOBS" OPENSSL_INCLUDE="$OPENSSL_INCLUDE" OPENSSL_LIB="$OPENSSL_LIB"

mkdir -p "$ROOT/resources/bin/$KEY"
cp "$ZSIGN_REPO/bin/zsign" "$ROOT/resources/bin/$KEY/zsign"
chmod +x "$ROOT/resources/bin/$KEY/zsign"

echo
echo "zsign ready: $ROOT/resources/bin/$KEY/zsign"
"$ROOT/resources/bin/$KEY/zsign" -v
