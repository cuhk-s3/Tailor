interface Build {
  compile: string;
  binary: string;
  check?: string;
  application?: string[]
}

function cmake(target: string, binary: string, options = "", source = ""): Build {
  return {
    compile: `cmake -S "$src${
        source}" -B . -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_C_FLAGS_RELEASE="-O3 -DNDEBUG" -DCMAKE_CXX_FLAGS_RELEASE="-O3 -DNDEBUG" ${
        options}
cmake --build . -j4 --target ${target}`,
    binary
  };
}

export const builds: Record<string, Build> = {
  zlib: {
    compile: `"$CC" -DHAVE_UNISTD_H -I"$src" -c "$src"/*.c
"$CC" -DHAVE_UNISTD_H -I"$src" "$src/test/minigzip.c" *.o -o minigzip
"$CC" -DHAVE_UNISTD_H -I"$src" "$src/test/example.c" *.o -o example`,
    check: `./example
./minigzip -6 -c "$src/zlib.h" > test.gz
./minigzip -d -c test.gz > restored
cmp "$src/zlib.h" restored`,
    binary: "minigzip",
    application: ["minigzip", "-6"]
  },
  libdeflate: cmake(
      "benchmark", "programs/benchmark",
      "-DLIBDEFLATE_BUILD_TESTS=ON -DLIBDEFLATE_BUILD_SHARED_LIB=OFF"),
  lz4: cmake("lz4cli", "lz4", "-DBUILD_SHARED_LIBS=OFF -DLZ4_BUILD_CLI=ON", "/build/cmake"),
  zstd: cmake(
      "zstd", "programs/zstd", "-DZSTD_BUILD_SHARED=OFF -DZSTD_BUILD_TESTS=OFF", "/build/cmake"),
  cjson: {
    compile: "\"$CC\" -I\"$src\" \"$src/cJSON.c\" \"$helpers/parse.c\" -lm -o parse-cjson",
    binary: "parse-cjson"
  },
  simdjson: {
    compile:
        "\"$CXX\" -std=c++17 -I\"$src/singleheader\" \"$helpers/parse.cpp\" \"$src/singleheader/simdjson.cpp\" -o parse-simdjson",
    binary: "parse-simdjson"
  },
  "libjpeg-turbo": cmake("cjpeg-static", "cjpeg-static", "-DWITH_SIMD=OFF -DENABLE_SHARED=OFF"),
  libwebp: cmake(
      "cwebp", "cwebp",
      "-DWEBP_BUILD_ANIM_UTILS=OFF -DWEBP_BUILD_EXTRAS=OFF -DWEBP_BUILD_VWEBP=OFF"),
  libpng: {
    compile: `cp "$src/scripts/pnglibconf.h.prebuilt" pnglibconf.h
set --
for file in "$src"/png*.c; do
  if [ "$file" != "$src/pngtest.c" ]; then set -- "$@" "$file"; fi
done
"$CC" -I. -I"$src" "$@" "$src/contrib/libtests/timepng.c" -lz -lm -o timepng`,
    binary: "timepng"
  },
  flac: cmake(
      "flacapp", "src/flac/flac",
      "-DBUILD_CXXLIBS=OFF -DINSTALL_MANPAGES=OFF -DWITH_OGG=OFF -DBUILD_TESTING=OFF"),
  ffmpeg: {
    compile:
        `"$src/configure" --cc="$CC" --disable-x86asm --disable-autodetect --disable-everything --disable-doc --disable-debug --enable-ffmpeg --enable-protocol=file --enable-demuxer=yuv4mpegpipe --enable-decoder=rawvideo --enable-encoder=mpeg4 --enable-muxer=m4v --optflags=-O3
make -j4 ffmpeg`,
    binary: "ffmpeg"
  },
  sqlite: {
    compile: `"$src/configure" --disable-shared CFLAGS=-O3
make -j4 sqlite3.c
"$CC" -DNDEBUG -DSQLITE_ENABLE_RTREE -I. "$src/test/speedtest1.c" sqlite3.c -ldl -lm -lpthread -o speedtest1`,
    check: "./speedtest1 --memdb --size 1 --verify --testset main",
    binary: "speedtest1"
  },
  postgres: {
    compile: `"$src/configure" --prefix="$PWD/dist" --without-icu --without-readline CFLAGS=-O3
make -j4
make install`,
    binary: "dist/bin/pgbench"
  },
  redis: {
    compile: `cp -R "$src"/. .
make -j4 MALLOC=libc OPTIMIZATION=-O3 redis-server`,
    binary: "src/redis-benchmark"
  },
  cpython: {
    compile: "\"$src/configure\" --without-ensurepip\nmake -j4",
    binary: "python",
    check: `./python -c 'import json, re; assert json.loads("[42]") == [42]'`
  },
  lua: {compile: "\"$CC\" -DLUA_USE_LINUX \"$src/onelua.c\" -lm -ldl -o lua", binary: "lua"},
  chibicc: {
    compile: "\"$CC\" -std=c11 -fno-common -Wno-switch \"$src\"/*.c -o chibicc",
    check: `echo 'int main(void) { return 0; }' > check.c
./chibicc -S -o check.s check.c
test -s check.s`,
    binary: "chibicc"
  },
  mold: cmake("mold", "mold", "-DMOLD_TARGETS=X86_64"),
  box2d: cmake(
      "benchmark", "bin/benchmark",
      "-DBOX2D_SAMPLES=OFF -DBOX2D_BENCHMARKS=ON -DBOX2D_VALIDATE=OFF -DBOX2D_UNIT_TESTS=OFF"),
  meshoptimizer: cmake("gltfpack", "gltfpack", "-DMESHOPT_BUILD_GLTFPACK=ON")
};

export function compile(name: string) {
  return [
    "sh", "-ec", `src=$PWD
cd "$1"
export CC="$2" CXX="$3"
helpers=$4
${builds[name].compile}`,
    "build", "{build}", "{compiler}", "{cxx}", import.meta.dirname
  ];
}
