# Session and measurement

The CLI binds the project's typed tools to one Pi session with sequential execution. The agent can inspect the project, compiler source and saved evidence. The session owns baseline selection, trial identifiers, budgets, scores and publication.

The LLVM backend pins the selected checkout at its Git HEAD. Capability discovery and control builds use the Clang and tools built from a private snapshot of that commit. A patch builds from the same commit with the same native Release configuration. The unmodified toolchain is cached under `.deps/llvm` or `COMPILER_AGENT_LLVM_CACHE`; `CMAKE_BUILD_PARALLEL_LEVEL` sets build parallelism.

The baseline freezes the project, compiler and recipe after a successful build, correctness checks and measurement. Build, test and benchmark commands are argument arrays launched from the project directory. Build recipes reference {project}, {build}, {compiler} and {cxx}. Each compiler wrapper inserts the selected optimization settings into Clang's arguments. For a CMake build, set CMAKE_C_COMPILER and CMAKE_CXX_COMPILER to the corresponding wrappers.

On Linux the first source change seeds one private session directory with the baseline source and Ninja build tree, preserving timestamps. A bind mount presents that directory at CMake's recorded paths during compiler builds. Switching patches applies the difference between their source trees. Ninja recompiles affected objects and relinks dependent tools. Each compiled patch has a separate runtime directory for subsequent samples and final project validation. An interrupted build is discarded before preparing another patch. Standalone replay can seed its own build from the baseline cache. On macOS or when the baseline build tree is unavailable, the runner builds the pinned compiler in the sample directory.

Each sample builds fresh project artifacts for the control and candidate, runs the same correctness checks and records both measurements. The size metric sums Mach-O __text or ELF .text and .text.* sections in the selected artifact. Runtime uses one warm-up and five timed executions per variant. The evaluator alternates which variant runs first and compares the arithmetic means of their five timed executions. A smaller candidate/control ratio wins.

The session records the method of each trial and the highest customization level in its ancestry. In round-based runs, `-n` sets the required count (default 5). Analysis, baseline measurement and final validation are outside this count. An experiment can measure several samples under a single ID. A result or candidate rejection charges the experiment once. A failure before any candidate outcome leaves the experiment blocked and the same request can retry. Each attempt retains compilation traces, command output and sample recipes under the session work directory. Tests and workloads run without network access and can write inside their own variant directory.

Pass `--max-usd AMOUNT` to budget model spending for one run. Exploration continues until spending reaches the requested amount or an explicit `-n` round limit is reached. A premature `finish` returns the remaining budget and exploration continues. Local builds, tuner samples and validation consume no model budget.

Pi reports a cost after each model response, using the provider's billed amount when available or its model pricing and token usage otherwise. A request started below budget can take the total above the limit. Once the limit is reached or a response cannot be priced, the session stops issuing model requests and validates the best measured selection locally. Without a measured baseline it exits with the evidence directory and no bundle. `run_status` exposes the live budget. The work directory's `budget.json` records known spending at shutdown, including provider and estimated subtotals and the number of unpriced responses. A delivered bundle includes the budget in `result.json`.

Finish independently rebuilds and checks the best improving candidate against a fresh control. If the improvement disappears or the candidate fails its checks, finish validates the baseline for delivery. In `result.json`, `elapsedSeconds` measures wall-clock time from compiler setup through this validation, including model calls, builds and benchmarks. The clock stops before the differential check and any fallback it triggers.

## Differential check

For a deterministic CPU application that accepts arbitrary bytes on stdin and writes its result to stdout, include a `stdin` command in the baseline recipe. The first argument must resolve to an executable in each variant's build. For example, a zlib build with a command-line compressor can use this recipe field.

```json
{"stdin": ["{build}/minigzip", "-c"]}
```

After a candidate retains its improvement, finish compares the two final builds for up to 600 seconds without model requests or experiment rounds. The sandbox gives each application separate writable scratch space. The session sends both applications the same reproducible byte streams of 1 to 65,536 bytes and compares exit status and complete binary stdout. It repeats the first input and any difference to check repeatability. Stderr is excluded.

`result.json` records the check under `correctness`. A completed comparison reports the trial, seed, case count and independent elapsed time. A pass requires matching results and at least two distinct control outputs. This tests agreement on the sampled inputs. It cannot detect a defect shared by both builds.

A confirmed difference yields `failed`. The session saves `input.bin`, `control.stdout` and `candidate.stdout` under `<work>/<correctness.directory>/correctness/`. The sibling `correctness.json` records the exit codes. An unstable result, a nonzero control exit, insufficient observations, an execution error or a single invocation exceeding 5 seconds or 16 MiB of stdout yields `inconclusive`. Both outcomes trigger baseline validation and delivery.

With no improving candidate, the check is `skipped`. A missing `stdin` command or unsupported backend such as Triton yields `unsupported` and leaves the ordinary validation decision in place.

## Delivery

The output contains result.json, the recipe and toolchain in config.json, candidates.json, compiler.diff and a standalone TypeScript build runner with its dependencies. Replay uses the recorded project and toolchain. With the recorded checkout and build dependencies it can rebuild a missing baseline compiler or apply the delivered patch at the pinned commit.
