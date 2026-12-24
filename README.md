# Tailor

Tailor specializes a compiler for a given project to reduce execution time or code size.

## Design

1. **Shared context across compiler stages.** A middle-end pass makes its decision before the back end emits machine code. A vectorizer, for instance, can estimate register pressure, but the resulting spills become observable only after register allocation. Tailor relates optimization remarks across stages by function and source location. The agent can compare measured builds, inspect the machine code and use the findings to revise an upstream decision. For native LLVM builds, it can compare IR and check small integer rewrites with Alive2. It records findings and evidence references in `shared-context.md`. [Cross-stage analysis](docs/implementations/analysis.md)

2. **Project-specific policies.** General-purpose compilers encode expert judgment in thresholds and cost models that must serve many workloads. Even a target-specific model that sums instruction costs at the IR level can miss operations that fuse during lowering. Tailor can specialize a decision rule for one project and evaluate it against the unmodified compiler on the same workload. [LLVM Developers’ Meeting, *Instruction Cost Modelling: Can we do better?*](https://llvm.org/devmtg/2025-10/slides/technical_talks/hickey.pdf)

See the [C and C++ performance workloads](docs/implementations/cpp-workloads.md) for fixed search and evaluation cases.

## Methods

The agent starts with an overview and can read [method skills](skills) as needed. See [compiler customization](docs/implementations/search.md) for the search and source editing rules.

* **Parameter and pass tuning** searches compiler option values and pass sequences. Hardcoded parameters can be exposed for search.
* **Policy changes** revise how the compiler ranks legal actions or chooses one directly. A policy can expose parameters for search.
* **Transformation changes** modify the implementation of a middle-end optimization or back-end lowering.

Experiments can target the **project**, a **source file** or a **function**. Parameters can be shared across files or tuned independently. Pass changes and compiler source edits can target a named function. CPU samples identify hot functions for runtime optimization, and text-symbol sizes identify large functions for size optimization. The session evaluates each candidate against the whole-project objective and publishes the best measured performance configuration. Code-size runs revalidate the selected compiler.

## Quick start

Configure a model in Pi and install Node.js 22.19 or later, Git, CMake, Ninja, Python 3 and a C/C++ toolchain. Linux also requires bubblewrap and, for CPU performance measurements, taskset from util-linux. Run the following commands from the repository root to optimize zlib for code size.

```sh
git submodule update --init third_party/llvm-project third_party/bench/cpp/zlib
npm ci
npm start -- -C third_party/bench/cpp/zlib --objective code-size
```

The [C and C++ benchmarks](third_party/bench/cpp) come from the [LLVM Opt Benchmark catalog](https://github.com/dtcxzyw/llvm-opt-benchmark-nightly/tree/a56b845ce5b8730ffa58edd051d8ecadd4d26373/repo). Tailor pins each project independently and groups them by workload in [`.gitmodules`](.gitmodules). Run `git submodule update --init third_party/bench` to fetch all benchmarks, or select a frontend such as `third_party/bench/cpp`.

Use `--objective performance` to measure runtime. For the bundled native projects, [prepare the fixed workloads](docs/implementations/cpp-workloads.md) before launch. The first run builds the pinned LLVM toolchain. The selected compiler bundle and `result.json` are written to `outputs/<session-id>/`.

Run `npm run evaluate -- outputs/<session-id> --performance` for an independent [performance report](docs/implementations/eval.md#performance). The search result stays in `result.json`.

After delivery, run `npm run evaluate -- outputs/<session-id>` to [compare the final applications](docs/implementations/eval.md) independently. The evaluator reads the application command from the delivered result and uses its own 10-minute budget.

The default toolchain is `llvm`. Use `--toolchain rustc` for Cargo projects or `--toolchain triton` for offline CUDA kernel compilation. [Rust setup](docs/implementations/rust.md) · [Triton setup](docs/implementations/triton.md)
