# CompilerAgent

CompilerAgent builds a customized compiler for a particular project and workload. A Pi agent chooses which compiler decisions to change. A TypeScript session owns the build recipe, correctness checks, measurements and final selection.

| Level | What can change | Tools |
| --- | --- | --- |
| Tuning | Joint search over build-wide and per-file parameters, and project-, file- or function-specific pass order | `tune_parameters`, `tune_pass_order` |
| Heuristic | How the compiler chooses among legal alternatives, within specified implementation files or cost-model functions | `change_heuristic` |
| Optimization | The implementation of a middle-end transformation or back-end optimization | `change_optimization` |

Use the optional `expose_parameters` step to make hardcoded policy values searchable on a prepared compiler. For both tuning tools, the agent defaults to a tuner-guided search of relevant parameter values or pass orders. The agent specifies an exact candidate only when measurements or compiler analysis strongly support it. Changing a decision rule in source carries a greater correctness burden than selecting a configuration. Changing a transformation can also change its legality conditions or emitted code. Every candidate must pass the project's frozen checks before its performance or code size can qualify it for delivery. The delivered result records the highest level used in its ancestry.

Shared analysis connects optimization decisions to the machine code produced for the same function. A later trial can cite a report, identify an upstream feature and test a predicted change against a fresh control. Use `analysis_context` with `query="functions"` to find ranked functions and their matching project files before choosing the scope of an experiment. The baseline supplies CPU samples for performance or a text-symbol size distribution for code size. During exploration the agent can call `collect_profile` on individual measured samples and their controls. Supply an existing `*.profile.json`, remarks, assembly or workload notes with `--shared-context`. The working directory and delivered bundle include `shared-context.md` with the experiment overview and agent notes. [Cross-stage analysis](docs/implementations/analysis.md)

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

Linux sessions reuse the baseline LLVM objects for incremental patch builds. Use `--max-usd 5` to keep exploring until measured model spending reaches $5, then automatically validate and deliver. Adding `-n` also stops exploration when the round limit is reached. The last response can take spending above the limit. Without a dollar budget, `-n 20` requires 20 experiment rounds before delivery. A tuner can sample multiple configurations in one round.

Manual trials and grid search run in TypeScript. For adaptive search, install the Optuna Python package for `python3`. Grid covers the full declared space. The agent chooses the Optuna trial budget. TPE uses the first 10 trials for startup sampling.

The output directory contains result.json and a standalone runner. Rebuild against the recorded project and toolchain with `node run.ts --work-dir /path/to/new-build`. Run `npm run check` for type checking, `npm run test:unit` for component tests and `npm test` for the full suite.

[Customization tools](docs/implementations/search.md) · [Session and measurement](docs/implementations/session.md)
