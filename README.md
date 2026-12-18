# Tailor

Tailor specializes a compiler for a given project to reduce execution time or code size.

## Design

1. **Shared context across compiler stages.** A middle-end pass makes its decision before the back end emits machine code. A vectorizer, for instance, can estimate register pressure, but the resulting spills become observable only after register allocation. Tailor links optimization remarks, machine-code evidence and workload profiles by build, translation unit and function. The agent can use a downstream observation from one build to revise an upstream decision in the next. [Cross-stage analysis](docs/implementations/analysis.md)

2. **Project-specific heuristics.** General-purpose compilers encode expert judgment in thresholds and cost models that must serve many workloads. Even a target-specific model that sums instruction costs at the IR level can miss operations that fuse during lowering. Tailor can specialize a decision rule for one project and evaluate it against the unmodified compiler on the same workload. [LLVM Developers’ Meeting, *Instruction Cost Modelling: Can we do better?*](https://llvm.org/devmtg/2025-10/slides/technical_talks/hickey.pdf)

## Methods

* **Parameter and pass tuning** searches compiler option values and pass sequences. Hardcoded parameters can be exposed for search.
* **Heuristic changes** revise the rule or cost model that ranks legal alternatives.
* **Transformation changes** modify the implementation of a middle-end optimization or back-end lowering.

Experiments can target the **project**, a **source file** or a **function**. Parameters can be shared across files or tuned independently. Pass changes and compiler source edits can target a named function. CPU samples identify hot functions for runtime optimization, and text-symbol sizes identify large functions for size optimization. The session evaluates each candidate against the whole-project objective and independently rebuilds and validates the selected compiler.

## Quick start

Configure a model in Pi and install Node.js 22.19 or later, Git, CMake, Ninja, Python 3 and a C/C++ toolchain. Linux also requires bubblewrap. Run the following commands from the repository root to optimize zlib for code size.

```sh
git submodule update --init third_party/llvm-project third_party/zlib
npm ci
npm start -- -C third_party/zlib --objective code-size
```

Use `--objective performance` to measure runtime. The first run builds the pinned LLVM toolchain. The validated compiler bundle and `result.json` are written to `outputs/<session-id>/`.

For deterministic CPU applications that process arbitrary bytes on stdin, Tailor can [compare the final builds](docs/implementations/session.md#differential-check) for up to 10 minutes outside the experiment timer. See `correctness` in `result.json` for the outcome.

The default toolchain is `llvm`. Use `--toolchain rustc` for Cargo projects or `--toolchain triton` for offline CUDA kernel compilation. [Rust setup](docs/implementations/rust.md) · [Triton setup](docs/implementations/triton.md)
