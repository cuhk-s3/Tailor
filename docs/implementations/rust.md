# Rust toolchain

On x86-64 Linux with glibc 2.30 or later, Tailor can use a stable Rust distribution with the LLVM shared library built from the Rust checkout's pinned LLVM submodule. Initialize the source and install the matching distribution before opening a Cargo project.

```sh
git submodule update --init third_party/rust
git -C third_party/rust submodule update --init src/llvm-project
rustup toolchain install 1.90.0 --profile minimal
npm start -- --toolchain rustc --rustc "$(rustup which --toolchain 1.90.0 rustc)" -C /path/to/project -n 5
```

The Rust adapter checks the distribution's compiler commit, builds LLVM with its Rust ABI suffix and checks that rustc can generate a native object. At build time the driver verifies the dynamic loader resolves the selected library. Control and candidate share the same rustc, Cargo and standard library. Compiler patches use the same incremental LLVM build machinery as Clang.

Vendor Cargo dependencies and provide a lockfile before starting a sandboxed experiment. Use pinned Cargo through `{cargo}`, supply `RUSTC={compiler}`, and build the release artifact under `{build}`. A recipe can select a binary and features using ordinary Cargo options. Tests and benchmark commands run from the project directory.

The code-size baseline uses rustc's `opt-level=z` and the performance baseline uses `opt-level=3`. LLVM options apply across compiled target crates or to a captured crate root. Cargo passes one root to rustc, which may compile several source modules and distribute their functions across codegen units. Selecting a crate root applies settings to that compilation, including its modules. An explicit pass sequence uses rustc's `no-prepopulate-passes` and `passes` options. Source changes can specialize LLVM transformations or heuristics. The driver captures LLVM optimization remarks during measured compilations of project target crates. Each rustc invocation has a separate analysis directory containing the raw YAML streams for its codegen units and the stages rustc runs (optimization, LTO and code generation). Stable rustc requires crate-scoped bootstrap for the remark directory option. When the driver enables bootstrap, it supplies an empty source feature allowlist. Build scripts, procedural macros and crates outside the project do not contribute unit reports.

Use `analysis_context` with `query="functions"` to find linkage names by crate root and `analyze_unit` to inspect pass decisions and machine metrics for a function. A remark can identify a different Rust module at its debug location when the build includes source locations. These records cover decisions reported by LLVM passes. Rust MIR and a complete trace of pass execution require separate instrumentation.
