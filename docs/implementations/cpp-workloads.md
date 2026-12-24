# Fixed C and C++ performance workloads

For the 20 projects under `third_party/bench/cpp`, the native LLVM CLI recognizes the canonical project path and loads a [fixed recipe](../../eval/benchmarks/cpp/build.ts) when the objective is performance. The [manifest](../../eval/benchmarks/cpp/workloads.json) defines the ordered search and held-out cases and their repetitions. The CLI builds, checks, measures and profiles the baseline before the first model request. The agent has no baseline tool in this mode. Other projects and objectives retain agent-defined recipes.

## Running zlib

Extract the 12 Silesia files directly under `.deps/datasets/files/`. Run from the repository root.

```sh
npm start -- -C third_party/bench/cpp/zlib -n 50 --objective performance
npm run evaluate -- outputs/<session-id> --performance
```

The first command runs minigzip at level 6 on the six search files. The second command requires an improving delivery and retained session builds. It measures the six search files and six held-out files separately, writes `performance.json` and leaves `result.json` unchanged. See [independent evaluation](eval.md).

The dataset root is `.deps/datasets/` on the machine running both commands. Prepare external data using the paths below. The repository excludes downloaded files. Keep the same paths and bytes across runs. The framework checks input availability when preparing each split. It does not download or fingerprint data. If setup fails, correct the inputs or build dependencies before retrying.

## Selection and scoring

Use the same search list for the initial control, profiling and every candidate. Choose the final compiler before exposing held-out results. Independently remeasure both lists on the delivered pair. Time the ordered list as one command including prescribed repetitions. Database drivers sum client times and exclude state resets. Use the session's paired warm-up and five measured runs. Report control time divided by candidate time for each list. Full speedup divides the sum of both control means by the sum of both candidate means. Full covers the declared cases, which can represent a specific operation such as compression.

The target is roughly half of control runtime per project. Keep related files together, share splits across comparable libraries and cover multiple types of work in search. Change a list, input, invocation, repeat count or build convention only in a new version. Never sample, reshuffle or rebalance at launch. Reject a missing case or failed command. Record the suite version, actual build options and CPU with each result.

Only search commands and case names are sent to the agent. Held-out cases receive no search feedback. The manifest and data live on the host and the sandbox can read host files. These public cases do not offer filesystem secrecy.

## Workload definitions

Resolve each command against the selected build. Braces denote substitutions, with `{linkArgs}` referring to a response file. `repeat` counts full command invocations within one case. Discard stdout for timing and check outputs separately. Prepare inputs before timing. Use the repository's pinned Clang with release optimization and no compiler patch for the control.

[Build definitions](../../eval/benchmarks/cpp/build.ts) specify the checks run for each sample. Zlib runs the upstream example and compares a decompressed header with its original. SQLite, CPython and chibicc use dedicated smoke tests. Other projects run their first search case as a smoke test. The last column lists broader recommended checks beyond the automatic tests.

| Project | Build and case definition | Recommended checks |
|---|---|---|
| zlib | Build upstream minigzip with the library and Unix headers enabled. Compress each file separately. | Run example and decode each gzip stream back to the input. |
| libdeflate | CMake with tests enabled, static library and explicit release `-O3`. Use the upstream benchmark with one file-sized chunk in bytes. It includes decompression. | Run CTest and require byte-for-byte round trips. |
| lz4, zstd | Build the upstream CLIs in `programs`. Use single-thread compression on individual files. | Run codec tests and decode with the control tool. |
| cjson | Build cJSON.c with a small driver. Load once, then parse the complete terminated buffer and free the DOM on each iteration. | Run CTest and compare parsed values against control. |
| simdjson | Compile the single-header distribution as C++17. Load one padded string and reuse one DOM parser across iterations. | Run DOM tests and compare parsed values against control. |
| libjpeg-turbo | Build static cjpeg with SIMD disabled for the pilot. Encode RGB PPM files. | Run CTest and compare decoded pixels to control output. |
| libpng | Build `contrib/libtests/timepng.c` with libpng and zlib. Use `--dissemble FILE 1` to read a single PNG without creating a temporary file in the read-only system directory. | Run pngtest and check decoded pixels. Reject skipped files. |
| libwebp | Build cwebp and encode the same RGB PPM files as cjpeg. | Run unit tests and compare decoded pixels to control output. |
| flac | Build the C encoder without Ogg support and encode prepared PCM WAV files. | Run library tests and verify decoded PCM. |
| ffmpeg | Use the native MPEG-4 encoder on raw YUV4MPEG input. The pilot disabled x86 assembly and external codecs. | Run relevant FATE tests and compare decoded frames and frame counts. |
| sqlite | Build speedtest1 with the amalgamation and `SQLITE_ENABLE_RTREE`. Each case starts with an empty in-memory database. | Compare `--verify` results for every test set. |
| postgres | Use a private local cluster with Unix sockets, no TCP, no locale and fsync disabled. Split each case at its last hyphen into script and scale. Recreate tables with `pgbench -i -s SCALE` before timing. Apply the seed only to transaction execution. | Run regression tests and check transaction counts, failures and balances. |
| redis | Build with libc allocation. Use a private Unix socket, disable persistence and TCP, and run `FLUSHALL SYNC` before each case. | Run command tests, verify request counts and compare final key contents. |
| cpython | Use the release interpreter with pyperformance 1.14.0 and pyperf 2.11.0. Set `PYTHONHASHSEED=706` and use a single worker with fixed loops. | Run interpreter tests for the exercised modules and verify benchmark outputs. |
| lua | Compile onelua.c with Linux support. Run the Lua harness with the per-case inner counts in the manifest. | Require the harness result assertions and run the upstream Lua tests. |
| chibicc | Build the compiler with C11 and `-fno-common`. Compile each named source to assembly with its own include directory. | Run the stage-one and stage-two tests and execute the rebuilt compiler. |
| mold | Build for x86-64. Replay the captured link arguments directly with local copies of all input objects. | Check link success, ELF structure and application smoke tests. |
| box2d | Enable CMake benchmarks in Release with samples off. Use the equals sign in every option. Run full scene steps in a writable directory. | Run unit and determinism tests. Verify the requested scene, worker and step counts. |
| meshoptimizer | Build gltfpack with `MESHOPT_BUILD_GLTFPACK=ON`. Write the compressed GLB in a private directory. | Run demo tests, decode the output and compare geometry with control. |

For server workloads, provide fixed executable clients under `clients/` in the dataset root. Redis needs `redis-cli` and `redis-benchmark`. PostgreSQL needs `pgbench` and Linux procfs. Pin the service and client to the selected CPU. Start the service and reset state outside the timed region. Keep the client binary fixed across variants when measuring the server. PostgreSQL measures scale transfer and Redis measures different operations. Neither split establishes generalization to arbitrary production traces.

## Input provenance

* `files/` contains the 12 [Silesia files](https://mattmahoney.net/dc/silesia.zip).
* `json/` uses [simdjson-data](https://github.com/simdjson/simdjson-data/tree/master/jsonexamples) with the case name plus `.json`. Each input is a complete document.
* `kodak/` contains [Kodak PNGs](https://r0k.us/graphics/kodak/) and RGB PPM conversions with the same stems. Group all representations of a picture together.
* `audio/` uses the standard `.ogg` examples from the [librosa catalog](https://github.com/librosa/librosa/blob/main/librosa/util/example_data/index.json). Decode once with SoundFile 0.14.0 to signed 16-bit WAV at native sample rate. These cases exercise lossless encoding of decoded audio.
* `video/` uses the first 60 complete frames and original header of each [Xiph](https://media.xiph.org/video/derf/) `{case}_cif.y4m` sequence. Save each excerpt as `{case}.y4m`.
* `models/` uses [Khronos glTF 2.0 samples](https://github.com/KhronosGroup/glTF-Sample-Models/tree/main/2.0) from each model's `glTF-Binary` directory.
* `awfy/` contains the [Are We Fast Yet Lua harness](https://github.com/smarr/are-we-fast-yet/tree/master/benchmarks/Lua) and its modules. Install pyperformance 1.14.0 and pyperf 2.11.0 with pip using `--target .deps/datasets/pytools`.
* `links/` contains mold repro archives for the release links of cwebp, gltfpack, Box2D benchmark, cjpeg-static, flac and libdeflate benchmark. Name the archives `{case}.tar` and preserve the `probe.elf.repro/response.txt` archive layout. Keep these archives fixed. Regenerating them can change object bytes, build paths and system libraries.

## Pilot measurements

The table gives elapsed seconds for a single serial pass over 238 project cases on Linux logical CPU 31 with Clang 23.1.6 (LLVM `5b10d2d74929eae78912771222c9855af97496f4`). Each case includes process startup and its declared repeats. Search share is search time divided by full time before rounding. These estimates guide split selection. They exclude builds, service setup, warm-ups and the session timer wrapper. The pilot used direct local commands and original link arguments. Replaying all six extracted mold archives locally produced byte-identical executables. The pilot times do not measure the cost of the session checks.

| Project | Search + held-out cases | Search (s) | Held-out (s) | Full (s) | Search share |
|---|---:|---:|---:|---:|---:|
| zlib | 6 + 6 | 4.563 | 5.017 | 9.579 | 47.6% |
| libdeflate | 6 + 6 | 1.714 | 1.711 | 3.425 | 50.1% |
| lz4 | 6 + 6 | 0.264 | 0.255 | 0.519 | 50.8% |
| zstd | 6 + 6 | 0.619 | 0.598 | 1.218 | 50.9% |
| cjson | 5 + 5 | 0.204 | 0.176 | 0.380 | 53.6% |
| simdjson | 5 + 5 | 0.315 | 0.272 | 0.587 | 53.7% |
| libjpeg-turbo | 12 + 12 | 0.155 | 0.156 | 0.311 | 49.9% |
| libpng | 12 + 12 | 0.318 | 0.320 | 0.638 | 49.8% |
| libwebp | 12 + 12 | 0.621 | 0.634 | 1.255 | 49.5% |
| flac | 4 + 4 | 0.263 | 0.243 | 0.506 | 52.0% |
| ffmpeg | 4 + 4 | 0.376 | 0.374 | 0.749 | 50.1% |
| sqlite | 4 + 4 | 2.256 | 2.244 | 4.500 | 50.1% |
| postgres | 3 + 3 | 0.776 | 0.800 | 1.576 | 49.2% |
| redis | 4 + 4 | 0.735 | 0.903 | 1.638 | 44.9% |
| cpython | 5 + 5 | 1.905 | 2.091 | 3.995 | 47.7% |
| lua | 6 + 6 | 1.755 | 1.754 | 3.510 | 50.0% |
| chibicc | 4 + 5 | 1.835 | 1.850 | 3.685 | 49.8% |
| mold | 2 + 4 | 0.714 | 0.680 | 1.395 | 51.2% |
| box2d | 7 + 8 | 22.811 | 22.929 | 45.740 | 49.9% |
| meshoptimizer | 4 + 4 | 0.535 | 0.532 | 1.067 | 50.1% |
