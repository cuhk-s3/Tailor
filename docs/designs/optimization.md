# Configured LLVM compilation

## Goal

The intended compiler is LLVM plus a configuration and an optional source patch. The agent discovers the settings; the user runs one script to apply them and compile a project. Evaluation belongs to the agent's search process, so ordinary compilation does not run tests, measure workloads or load experiment results.

## Task instructions and tool selection

The CLI generates a session entry point containing project paths, the experiment limit and enabled operations. The `--objective` option selects [code size](../../prompts/code-size.md) or [performance](../../prompts/performance.md). It directs the agent to [prompts/optimize.md](../../prompts/optimize.md) for the shared protocol and only the selected guides under `prompts/tools/` for method-specific instructions. The protocol owns baseline evaluation, experiment accounting and delivery; tool guides own search and optimization decisions. [prompts/common-errors.md](../../prompts/common-errors.md) provides the repair checklist. These files are executable task instructions; project documentation remains under `docs/`.

`--tools` selects the operations the agent can use. All tools are enabled by default. `autotune` searches existing settings and pipelines. The `inlining`, `regalloc` and `eviction` advisors can change their respective decisions. `cost_model` can revise the estimated cost of an existing legal rewrite. The [general patch operation](../implementations/llvm-builds.md) can change the rewrite itself, add a mid-end pass, or implement new backend lowering. Each source operation supports direct evaluation. Searching flags alongside a source patch requires `autotune`.

Tool selection constrains the agent's permitted optimization mechanisms, including custom implementations. It is an instruction boundary, not API access control: `ops.load()` remains independent of the launcher. The CLI loads the protocol directly.

## Cost-model specialization

The objective includes a cost model specialized to the project, target and selected objective. Assembly-guided changes can calibrate constants, revise formulas, introduce context-dependent estimates and features, or replace a localized profitability heuristic. The agent investigates missing distinctions when a shared constant helps some patterns and harms others, and validates decision changes, the selected metric and compilation overhead. The [cost-model workflow](../../prompts/tools/cost-model.md) owns this reasoning and validation; the [operation](../implementations/cost-model.md) builds the resulting LLVM patches using an isolated or existing checkout.

## Delivery

```text
output/
  config.json
  run.py
  llvm.patch
  candidates.json
  impl/              # optional compilation support
```

`config.json` describes compilation: the project, full LLVM base commit, compiler location, patch path, and commands or policy parameters. A nonempty patch also needs a local LLVM repository and LLVM build settings. Its structure is defined by [templates/delivery.json](../../templates/delivery.json). Commands contain the selected flags; extra implementation settings use a name/value array in `parameters`. Settings belong in configuration rather than being duplicated in scripts.

`config.json` also contains `best_result`: the selected candidate ID, metric, baseline and candidate measurements, absolute savings, percentage reduction, correctness and final validation. Code size uses `text_size` in bytes. Performance uses `runtime` in seconds and names the benchmark. This summarizes the best accepted setup confirmed through the delivered runner. When the baseline is retained, the candidate ID is null and savings are zero. Unavailable measurements remain null. Compilation does not consume this result summary.

`run.py` reads the configuration and compiles. It accepts `--config`, defaulting to the file beside the script, and `--work-dir` for a new build directory. Relative configuration paths resolve against the configuration file. Compilation output stays in that work directory. The script has no dependency on the evaluator or candidate history and does not collect, inspect or copy the resulting artifact.

`llvm.patch` captures changes relative to the recorded LLVM commit and may be empty. This preserves LLVM modifications without distributing a compiler installation. For an empty patch, the script uses the configured compiler after checking its reported commit. For a nonempty patch, `llvm.source_mode` chooses a private checkout (`isolated`, the default) or an exclusively available clean existing checkout at that commit (`in_place`). The runner checks and applies the patch, builds LLVM with the configured settings, then uses that build to compile the project. A failed checkout, patch or build stops execution; it never silently falls back to an unpatched compiler. Isolated mode leaves the original checkout untouched; in-place mode leaves the applied patch in source and requires explicit restoration before reuse. The runner uses the standalone LLVM build helper copied to `impl/llvm.py`, sharing patch-build behavior with the cost-model operation.

`impl/` can hold supporting scripts, policies and adapters that `run.py` imports or invokes during compilation. It is optional, and `run.py` remains the single public entry point. Parameters stay in configuration. Search scripts and evaluation adapters stay in scratch. The [runner template](../../templates/run.py) provides the basic LLVM and compilation flow; the agent can adapt it when a project needs additional compiler tools or native advisor selection flags.

## Candidate history

`candidates.json` is an array containing one item per session experiment. A direct candidate evaluation is one experiment; an entire autotune invocation is also one experiment, independent of its internal trial count. Each item records its identifier, methods, rationale, named parameters, whether it counts against the budget, and result. Parameter values are scalars or scalar arrays; compound values can be encoded as JSON strings. An autotune item includes the search space, trial count, seed and best measured configuration; per-trial details stay in scratch. Results include status, correctness, baseline and candidate measurements in the selected unit, and a failure reason where applicable. Count valid evaluation outcomes, including regressions and confirmed candidate-caused failures; unavailable measurements are null. Environment and integration failures consume no budget: repair and retry within the same item, retaining attempt logs in scratch. An unresolved infrastructure blocker leaves an item blocked and uncounted. Ten evaluated experiments produce ten counted items, without separate repair, baseline, analysis or final-validation entries. Internal autotune trials do not consume the session experiment budget; their count is chosen independently to suit the search.

The agent maintains pending and completed records in scratch and returns the full array in its final structured response. Final confirmation is recorded in `config.best_result.validation`. This compact history explains the experiment outcomes without becoming a second execution interface.

Each experiment owns its analysis and artifacts under the [session trial layout](../implementations/shared-context.md). There is no output `logs/`, `artifacts/`, `compiler/` or separate summary. The launcher separates `--output` from `--work-dir`; generated outputs and scratch directories are ignored by Git.

## Structured handoff

In the native TUI the agent writes the final response to `.runs/<session>/delivery.json`. After the user exits Codex, the launcher validates the file against `templates/delivery.json` before publication. In batch mode the launcher passes the same schema through Codex's `--output-schema` and saves the final response with `--output-last-message` to `.runs/<session>/delivery.json`. The response contains completion status, a reason, configuration and candidate history. All schema object fields are required; unused nullable fields are null and unused arrays are empty.

The agent prepares runtime files and a draft configuration in `.runs/<session>/bundle/`, then tests that bundle. For a completed response, the launcher writes `config.json` and `candidates.json` from the response and copies `run.py`, `llvm.patch` and optional `impl/` into output. Draft JSON files and other scratch files are not copied. External paths must survive relocation; runtime files must not depend on scratch.

An incomplete response or nonzero Codex exit leaves the work in scratch and returns failure. Publication errors also fail the CLI and may leave partial output. The agent verifies the measurements and generated compiler before handing the response to the launcher.

## Validation

The agent validates the selected setup by invoking the staged compilation script in a fresh work directory, then testing and measuring that build separately. This checks that the script reproduces the chosen configuration without turning compilation into an evaluation pipeline. If no candidate improves the baseline, the delivered configuration remains the baseline.

The [optimization protocol](../../prompts/optimize.md) owns search and validation. Its evaluator and intermediate files remain development tools; users compile with the delivered configuration, script, patch, any required `impl/` code and declared compiler or source dependencies.
