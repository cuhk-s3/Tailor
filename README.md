# CompilerAgent

CompilerAgent builds a customized compiler for a particular project and workload. A Pi agent chooses which compiler decisions to change. A TypeScript session owns the build recipe, correctness checks, measurements and final selection.

| Level | What can change | Tools |
| --- | --- | --- |
| Tuning | Build-wide or per-file parameter values and the order of existing optimization passes | `tune_parameters`, `tune_pass_order` |
| Heuristic | How the compiler chooses among legal alternatives, within specified implementation files | `change_heuristic` |
| Optimization | The implementation of a middle-end transformation or back-end optimization | `change_optimization` |

Both tuning tools accept a hand-picked candidate or a bounded search delegated to a tuner. Changing a decision rule in source carries a greater correctness burden than selecting a configuration. Changing a transformation can also change its legality conditions or emitted code. Every candidate must pass the project's frozen checks before its performance or code size can qualify it for delivery. The delivered result records the highest level used in its ancestry.

Shared analysis connects optimization decisions to the machine code produced for the same function. A later trial can cite a report, identify an upstream feature and test a predicted change against a fresh control. Supply existing remarks, assembly or workload notes with `--shared-context`. [Cross-stage analysis](docs/implementations/analysis.md)

## Project layout

The Pi session and prompts live in `agent/`. Agent-facing tools are grouped by purpose in `agent/tools/`. The compiler interface lives in `agent/compiler/customization.ts`, with the LLVM implementation and its build runner in `agent/compiler/llvm/`.

Component tests live in `tests/unit/`. Session and CLI integration tests live in `tests/integration/` and can be run separately with `npm run test:integration`.

## Run with the LLVM backend

LLVM is the supplied backend for native C/C++ projects. Install Node.js 22.19 or newer, Git, CMake, Ninja, Python 3 and a C/C++ toolchain capable of building the selected LLVM revision. The baseline compiler and LLVM utilities are built from the committed HEAD of `third_party/llvm-project`. Use `--compiler-source DIR` to select another LLVM checkout. Builds use sandbox-exec on macOS or bubblewrap on Linux. Configure a model through Pi.

```sh
git submodule update --init third_party/llvm-project
npm ci
npm start -- -C /path/to/project --objective code-size
npm start -- -C /path/to/project --objective performance --shared-context benchmark.md -n 8 --no-tui
```

Linux sessions reuse the baseline LLVM objects for incremental patch builds. Use `-n 20` to complete 20 experiment rounds before delivery. A tuner can sample multiple configurations in one round.

Manual trials and grid search run in TypeScript. For adaptive search, install Optuna 4 and put its `optuna` executable on PATH. Source changes require Git, CMake and a checkout containing the installed compiler's commit. Supply it with `--compiler-source` or initialize third_party/llvm-project.

The output directory contains result.json and a standalone runner. Rebuild against the recorded project and toolchain with `node run.ts --work-dir /path/to/new-build`. Run `npm run check` for type checking, `npm run test:unit` for component tests and `npm test` for the full suite.

[Customization tools](docs/implementations/search.md) · [Session and measurement](docs/implementations/session.md)
