# Triton CUDA kernels

The Triton adapter specializes LLVM for an ahead-of-time CUDA kernel. Triton's pinned Python distribution lowers the kernel through TTIR and TTGIR and links its device libraries. The adapter takes the resulting LLVM IR before Triton's built-in LLVM optimization, runs the selected source-built `opt` and NVPTX `llc`, then assembles PTX with Triton's `ptxas`. Control and candidate share the specialization, frontend and assembler. Compiler patches affect the LLVM stages.

Initialize the source and create a worktree at the LLVM revision recorded by Triton. The Python environment needs Triton 3.5.1 and the project's import dependencies.

```sh
git submodule update --init third_party/triton third_party/llvm-project third_party/bench/triton/liger-kernel
rev=$(cat third_party/triton/cmake/llvm-hash.txt)
git -C third_party/llvm-project fetch --depth 1 origin "$rev"
mkdir -p .deps/triton
git -C third_party/llvm-project worktree add --detach "$PWD/.deps/triton/llvm-source" "$rev"
python3 -m venv .deps/triton/venv
.deps/triton/venv/bin/pip install triton==3.5.1
npm start -- --toolchain triton --python .deps/triton/venv/bin/python -C third_party/bench/triton/liger-kernel --objective code-size
```

The build recipe invokes `{compiler} SOURCE --kernel NAME --arch CAPABILITY --signature JSON --constants JSON -o OUTPUT.cubin`. The source is an importable Python file containing a Triton JIT function. The signature maps runtime argument names to Triton types. Constants bind compile-time arguments. The optional `--options JSON` supplies fixed backend options such as the warp count. The driver writes the cubin and its launch metadata beside it.

The size objective measures the selected cubin's executable text sections. A recipe that names a different artifact fails validation. A file override selects kernels compiled from that Python file. Function pipeline patches can use the kernel linkage name and its LLVM debug source location. Targeted builds record the optimizer pass trace. Each captured unit records TTIR, TTGIR, LLVM IR, optimization remarks, optimized bitcode and PTX. Producing and disassembling a cubin works offline. Executing that cubin requires a compatible GPU.
