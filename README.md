# CompilerAgent

CompilerAgent generates a project-specific LLVM compiler for code size or runtime performance.

## Usage

Run from the CompilerAgent directory with `codex` available on `PATH`:

```sh
python cli.py -C third_party/zlib --objective code-size
python cli.py -C third_party/zlib --objective performance
```

Code size minimizes the selected artifact's `.text` bytes against Clang `-Oz`. Performance minimizes median elapsed seconds on a representative benchmark against Clang `-O3`. To specify a benchmark command and inputs, supply them in a file with `--shared-context FILE`.

In a terminal, Codex opens its native UI. When the agent confirms delivery, type `/quit` to return to the launcher and publish the bundle. Use `--no-tui` for unattended runs. Redirected input or output also selects batch mode. All tools are enabled by default.

```sh
python cli.py -C third_party/zlib --tools cost_model
python cli.py -C third_party/zlib --tools llvm_patch
python cli.py -C third_party/zlib --tools autotune cost_model -n 20
```

| Option | Purpose | Default |
| --- | --- | --- |
| `-C`, `--project` | Project to optimize | Current directory |
| `--objective` | Optimization goal, `code-size` or `performance` | `code-size` |
| `--tools` | Enabled operations: `autotune`, `inlining`, `regalloc`, `eviction`, `cost_model`, `llvm_patch` | All |
| `-n`, `--max-experiments` | Maximum evaluated experiments | `5` |
| `--output` | Final compiler bundle directory | `outputs/session-TIMESTAMP` |
| `--shared-context FILE` | Pre-collected evidence for the agent (repeatable) | None |
| `--work-dir` | Intermediate builds, experiments and logs | `.runs/session-TIMESTAMP` |
| `-m`, `--model` | Model used by the agent | Configured Codex model |
| `-p`, `--model-provider` | Provider used by the agent | Configured Codex provider |

Each experiment has a numbered directory under `trials/`. The agent shares findings across compiler stages through a session evidence pool. See [shared context and trial directories](docs/implementations/shared-context.md).

The [AI4Compiler experiment](docs/implementations/ai4compiler.md) compares three tool selections on zlib.

Use `cost_model` to change how LLVM prices existing legal rewrites. Use `llvm_patch` to implement the rewrite itself, from a new mid-end IR pass to target-specific lowering. Advisor tools (`inlining`, `regalloc`, `eviction`) specialize their named decisions. See the [cost-model guide](prompts/tools/cost-model.md), [LLVM patch guide](prompts/tools/llvm-patch.md) and [advisor guide](prompts/tools/advisor.md).

The final bundle contains `config.json`, `run.py`, `llvm.patch`, `candidates.json` and any required `impl/` support. See the [compiler bundle design](docs/designs/optimization.md) for details, or run `python cli.py --help` for all options.

Configuration and experiment history follow the [delivery schema](templates/delivery.json). The launcher writes these JSON files and copies the agent-tested runtime files from scratch into the final bundle.
