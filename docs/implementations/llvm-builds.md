# LLVM patch builds

The `inlining`, `regalloc`, `eviction`, `cost_model` and `llvm_patch` operations share patch inputs in [ops/_llvm.py](../../ops/_llvm.py) and construction in [utils/llvm.py](../../utils/llvm.py). Each builds an agent-authored LLVM patch and returns tools for project evaluation. Operation names identify the intended optimization scope; the build helper does not inspect or enforce patch semantics.

Use `llvm_patch` to implement a new IR transformation, extend an existing pass, or change backend lowering or machine instructions. The patch can include the analyses, legality checks and cost calculations the rewrite needs. Supply a Git diff relative to the LLVM repository root, including any new source files and their build and pipeline integration.

## Interface

```python
import ops

result = ops.load("llvm_patch").run(
    source="/path/to/llvm-project",
    commit=base_commit,
    patch="/path/to/candidate.patch",
    output="/path/to/new/scratch/build",
    cmake_args=["-DCMAKE_BUILD_TYPE=Release", "-DLLVM_ENABLE_PROJECTS=clang",
                "-DLLVM_ENABLE_ASSERTIONS=ON", "-DLLVM_TARGETS_TO_BUILD=X86"],
    jobs=4,
)
```

`source` is a local LLVM Git repository containing the requested full commit and objects. The output must be new and outside that repository. With `source_mode="isolated"` (the default), the helper creates a shared local clone, checks out the commit detached, snapshots the supplied patch, checks its applicability and applies it. Uncommitted changes in the source checkout are not copied. An empty patch builds the unmodified control. The source repository must remain available while using the cloned checkout.

`source_mode="in_place"` uses the existing source checkout without cloning or checking out another revision. Its HEAD must equal `commit`, and tracked and untracked files must be clean. The caller reserves exclusive use of the checkout. The helper applies the patch and leaves it in place on success or build failure; it never resets source automatically. Before another candidate, the caller preserves the patch, restores session-owned changes to the base and removes only patch-created files. Existing user edits must be preserved. Each invocation still uses a new output/build directory; direct incremental builds are permitted by the tool guide.

`cmake_args` is the complete list of CMake `-D` definitions. Defaults enable a Release Clang build with assertions; callers choose target backends and other build settings explicitly when needed. `targets` defaults to `clang`, `opt`, `llc`, `llvm-objdump` and `llvm-size` and can select a nonempty subset. Executables must be produced under `build/bin`. `jobs` defaults to two; `timeout` defaults to 3600 seconds for the entire checkout, patch and build sequence.

## Results and failures

A completed result contains `tools`, mapping each requested tool to its absolute executable path, and records the base commit, patch SHA-256 and build settings. The output retains the patch, build, source checkout in isolated mode, numbered stdout/stderr logs, `commands.jsonl` and `result.json`. These are scratch records, not final delivery files.

Invalid inputs and existing output directories raise errors before building. Command failures, missing commit objects, invalid patches, timeouts and missing tool executables produce a failed result with no usable tool paths. Interruptions terminate active command groups, preserve an interrupted result and propagate to the caller. Build workers are terminated on timeout or interruption. The helper disables implicit Git lazy fetching; missing source objects must be supplied explicitly.

A completed LLVM build only establishes that tools were produced. The caller must run relevant LLVM tests, compile the project with those exact tools, verify the changed decisions and compare correctness and the selected metric against the fixed baseline and a matching unmodified compiler control.

## Delivery integration

[utils/llvm.py](../../utils/llvm.py) is the shared standard-library helper used by the operation. For a delivered patch, the agent copies it to `impl/llvm.py`, which the [runner template](../../templates/run.py) imports only for nonempty patches. This keeps patch application consistent without making compilation depend on the evaluator or operations package. The helper writes build logs under the caller's work directory; final output retains the configuration, patch, runner, needed implementation and compact candidate history.
