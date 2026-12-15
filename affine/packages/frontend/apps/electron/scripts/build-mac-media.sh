#!/bin/bash
# Build standalone LGPL tools. Use only Apple's system libraries at runtime.
set -euo pipefail
dest=$1
work=$(mktemp -d /tmp/ordin-media.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
mkdir -p "$dest/licenses"
cp "$0" "$dest/build-mac-media.sh"
cd "$work"
prefix=$work/install
jobs=$(sysctl -n hw.ncpu)
export MACOSX_DEPLOYMENT_TARGET=12.0
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
export PKG_CONFIG_PATH=""
export CFLAGS=-O2 CPPFLAGS="-I$prefix/include" LDFLAGS="-L$prefix/lib"

source_archive() {
  echo "Fetching $1"
  curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' "$2" -o archive
  echo "$3  archive" | shasum -a 256 -c -
  mkdir "$1"
  tar xf archive --strip-components 1 -C "$1"
}

source_archive pkgconf https://distfiles.ariadne.space/pkgconf/pkgconf-2.3.0.tar.xz 3a9080ac51d03615e7c1910a0a2a8df08424892b5f13b0628a204d3fcce0ea8b
source_archive ogg https://downloads.xiph.org/releases/ogg/libogg-1.3.6.tar.xz 5c8253428e181840cd20d41f3ca16557a9cc04bad4a3d04cce84808677fa1061
source_archive vorbis https://downloads.xiph.org/releases/vorbis/libvorbis-1.3.7.tar.xz b33cc4934322bcbf6efcbacf49e3ca01aadbea4114ec9589d1b1e9d20f72954b
source_archive opus https://downloads.xiph.org/releases/opus/opus-1.5.2.tar.gz 65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1
source_archive lame https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e
source_archive vpx https://github.com/webmproject/libvpx/archive/refs/tags/v1.16.0.tar.gz 7a479a3c66b9f5d5542a4c6a1b7d3768a983b1e5c14c60a9396edc9b649e015c
source_archive ffmpeg https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz 8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac

build() (
  cd "$1"
  shift
  ./configure --prefix="$prefix" --disable-shared "$@"
  make -j "$jobs"
  make install
)
build pkgconf
ln -s pkgconf "$prefix/bin/pkg-config"
export PATH="$prefix/bin:$PATH"
build lame --disable-frontend --disable-decoder --build="$(uname -m | sed s/arm64/aarch64/)-apple-darwin" &
lame=$!
build opus --disable-extra-programs --disable-doc &
opus=$!
build vpx --disable-examples --disable-tools --disable-unit-tests --disable-docs &
vpx=$!
build ogg
# Older Vorbis configure scripts pass a linker flag removed in Xcode 26.
sed -i '' 's/-force_cpusubtype_ALL//g' vorbis/configure
build vorbis
wait "$lame"
wait "$opus"
wait "$vpx"
build ffmpeg --disable-autodetect --disable-network --disable-debug --disable-doc \
  --disable-ffplay --enable-zlib --enable-bzlib --enable-iconv --extra-libs=-liconv --enable-videotoolbox \
  --enable-libmp3lame --enable-libopus --enable-libvorbis --enable-libvpx \
  --pkg-config-flags=--static --extra-cflags="-I$prefix/include" --extra-ldflags="-L$prefix/lib"

for name in ffmpeg ffprobe; do
  tool="$prefix/bin/$name"
  "$tool" -version
  if otool -L "$tool" | tail -n +2 | grep -Ev '^[[:space:]]+(/usr/lib/|/System/Library/)'; then
    echo "Non-system dependency in $name" >&2
    exit 1
  fi
  cp "$tool" "$dest/"
done
for name in ogg vorbis opus lame; do
  cp "$name/COPYING" "$dest/licenses/$name.txt"
done
cp lame/LICENSE "$dest/licenses/lame-notice.txt"
cp vpx/LICENSE "$dest/licenses/vpx.txt"
cp vpx/PATENTS "$dest/licenses/vpx-patents.txt"
cp ffmpeg/COPYING.LGPLv2.1 "$dest/licenses/ffmpeg.txt"
