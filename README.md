# CompilerAgent

CompilerAgent is aimed to generate a customized compiler for any project.

## Usage

Run from the CompilerAgent directory with `codex` available on `PATH`:

```sh
python cli.py -C third_party/zlib
```

All tools are enabled by default. 

```sh
python cli.py -C third_party/zlib --tools cost_model
python cli.py -C third_party/zlib --tools llvm_patch
python cli.py -C third_party/zlib --tools autotune cost_model --max-experiments 20
```

| Option | Purpose | Default |
| --- | --- | --- |
| `-C`, `--project` | Project to optimize | Current directory |
| `--tools` | Enabled operations: `autotune`, `inlining`, `regalloc`, `eviction`, `cost_model`, `llvm_patch` | All |
| `--max-experiments` | Maximum evaluated experiments | `5` |
| `--output` | Final compiler bundle directory | `outputs/session-TIMESTAMP` |
| `--shared-context FILE` | Pre-collected evidence for the agent (repeatable) | None |
| `--work-dir` | Intermediate builds, experiments and logs | `.runs/session-TIMESTAMP` |
| `-m`, `--model` | Model used by the agent | Configured Codex model |
| `-p`, `--model-provider` | Provider used by the agent | Configured Codex provider |

Each experiment has a numbered directory under `trials/`. The agent shares findings across compiler stages through a session evidence pool. See [shared context and trial directories](docs/implementations/shared-context.md).

Advisor tools (`inlining`, `regalloc`, `eviction`) generate C++ decision-policy patches and rebuild LLVM; see the [advisor guide](prompts/tools/advisor.md).

The final bundle contains `config.json`, `run.py`, `llvm.patch`, `candidates.json` and any required `impl/` support. See the [compiler bundle design](docs/designs/optimization.md) for details, or run `python cli.py --help` for all options.

Codex returns configuration and experiment history through a [native output schema](templates/delivery.json). The launcher writes these JSON files and copies the agent-tested runtime files from scratch into the final bundle.
