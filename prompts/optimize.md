# Compiler optimization

## Task

Produce a reproducible project-specific compilation setup that minimizes `.text` bytes against a fixed Clang `-Oz` baseline while preserving required behavior and public interfaces. Deliver a compiler bundle with one configuration and one execution entry point so the setup can run without an agent session. Follow the [bundle design](../docs/designs/optimization.md) for its compilation-only entry point, LLVM patch and compact candidate history. LLVM performs the transformations; choose compilation strategies using the methods described below.

The objective is `text_size`: sum `.text` and `.text.*` section bytes in the selected artifact, across all members of an archive. Other sections and file headers are excluded. Do not move code to differently named sections to reduce the score. Accept a smaller candidate only after its configured correctness checks pass.

## Method selection

Use the project, toolkit path, output directory, scratch directory, experiment limit and enabled tools supplied by the session. If tools are unspecified, all operations listed by `ops.available()` are enabled. Read only the applicable tool guides before using them:

* `autotune`: [parameter search](tools/autotune.md).
* `inlining`, `regalloc`, `eviction`: [advisor policies](tools/advisor.md), applying the shared guidance only to enabled advisor operations.
* `cost_model`: [LLVM cost-model design](tools/cost-model.md).
* `llvm_patch`: [general LLVM optimization patches](tools/llvm-patch.md).

The enabled tools define the permitted optimization mechanisms, including direct implementations outside `ops`. `autotune` enables compiler-parameter and pass-pipeline search, including evidence-supported direct probes; each advisor enables native C++ patches to its decision policy, including policy-local estimates; `cost_model` enables LLVM cost-source patches and their direct evaluation. Do not reproduce a disabled mechanism through shell commands or a custom script. Baseline compilation, diagnostics, disassembly, evaluation, environment repair and final delivery remain available for every selection. Necessary integration flags are allowed without enabling general flag tuning.

A session with `llvm_patch` can directly evaluate any LLVM optimization patch, including a new pass, advisor or cost model. Record the enabled operation used to build the patch in `methods`. Searching flags or pipelines alongside a patch also requires `autotune`. Without `llvm_patch`, each source change requires its corresponding specialized operation. Cross-links describe optional combinations, not requirements to enable another tool.

Plan initial experiments across enabled, applicable mechanisms before repeatedly refining one approach. Reserve an initial experiment for each when the budget permits, then deepen promising directions. Disabled tools need no feasibility investigation, experiment reservation or blocker explanation. Record concrete blockers for enabled tools and revisit them when resolved.

After the initial experiments, compare measured gains, local regressions, evaluation cost and unresolved hypotheses to choose where to invest the remaining budget. Carry forward the best validated configuration while testing complementary changes. Classify experiments by what changes: searching flags, exposed cost coefficients or pass pipelines remains configuration tuning; native advisor experiments change decision logic in LLVM and evaluate the rebuilt compiler; a cost-model source experiment changes LLVM cost formulas, contextual estimates or TTI behavior through a patch and evaluates the rebuilt compiler. Record the method alongside the operation in candidate records so a label or autotune wrapper does not hide what was explored.

When `cost_model` is enabled, reserve an initial source-level experiment when assembly evidence identifies a relevant cost-model change and the matching LLVM source can be built. Tuning exposed cost coefficients can inform that experiment but does not satisfy it. Once a source or build blocker is resolved, reconsider the reserved experiment before spending the remaining budget on parameter refinements. If source-model changes are inapplicable, record the investigated cost terms and concrete reason; cheaper flag tuning alone is not a reason to skip it.

## Record candidates

Maintain candidate records in scratch with one item per logical session experiment, using the candidate shape in [the delivery schema](../templates/delivery.json). Return the complete array as `candidates` in the final response; the launcher writes output `candidates.json`. Environment and integration repairs update the same item; they do not create extra candidates. A proposed LLVM optimization patch and its project evaluation have one item; a direct candidate evaluation has one item; an entire autotune invocation also has one item, recording its search space, trial count, seed and best measured configuration and result. Internal autotune trials belong in scratch, not separate output items. Each item includes `methods`, `rationale`, named `parameters`, `counted` and `result`. Results include status, correctness, `baseline_bytes`, `candidate_bytes` and any failure reason; use null for unavailable measurements. Parameters are name/value entries supporting scalars and scalar arrays; use names such as `flags`, `trials`, `seed` and `space.inline-cost`. Use a JSON string only for compound settings that cannot fit these values. Set `counted` to false for pending, interrupted or infrastructure-blocked experiments without a valid outcome. Add a pending entry before execution and update that same entry after completion through one atomic writer. Baseline, analysis and final confirmation are not extra experiment items.

Keep detailed analysis, commands, configuration snapshots, policy versions, diagnostics and evaluation results in the scratch directory. The output history only needs enough parameters and results to compare candidates; do not copy these scratch records into output or add a separate summary or Markdown log.

## Establish the baseline

Inspect the project, build instructions, tests and target requirements. Identify one deliverable to measure consistently, such as an archive, shared library or executable. If several independent deliverables exist and no target is specified, clarify which artifact to optimize before searching.

Create an evaluation configuration with a named `oz` baseline whose actual compiler commands use `-Oz`; the evaluator does not add flags. Inspect generated commands for overriding options. Record compiler path and version, source revision, target, build configuration and artifact path.

Build and test the baseline before searching. Keep it fixed, and preserve matching functionality, target compatibility, dependencies, exported symbols, debug/stripping policy and packaging across variants. Use fresh build directories to avoid stale objects. Analyze the supplied project from its own evidence rather than adopting historical candidates as defaults.

## Analyze opportunities

Locate major `.text` contributors by object and function, then inspect source, IR and assembly using the actual compilation settings. Use `-Oz` as the primary context. O0/O3 IR comparisons can reveal structural differences but cannot identify which pass or parameter caused them; O0 IR may contain `optnone`.

Collect remarks with `-fsave-optimization-record`. Inspect pass changes with `-print-changed=diff-quiet` or `-print-before`/`-print-after`, narrowing output with `-filter-print-funcs` and, for changed-IR reports, `-filter-passes`. Pass LLVM options through Clang with `-mllvm`. In `opt`, `-debug-pass-manager` shows execution order rather than optimization reasoning.

Use targeted `-debug-only` logs only when the compiler supports them, typically in a build with assertions enabled. Otherwise use remarks, IR and matching LLVM source. Diagnostic coverage is incomplete; absent remarks do not prove that an option is irrelevant.

Use the evidence to screen parameters, ranges and policies. When `autotune` is enabled, favor a broad supported autotune space and explore before fixing concrete values; direct selection requires high-confidence evidence as described in the "Choose the space" section of the [autotune reference](tools/autotune.md). Record affected code, the decision being changed and expected outcomes. Distinguish legality restrictions from profitability thresholds. Cost units and IR instruction counts are not measured `.text` bytes. Confirm extracted examples in the complete project and retain reproducible commands for probes.

## Connect to evaluation

Add the supplied toolkit path to `sys.path` in the project-specific driver before importing `ops` and `eval`. These are Python interfaces, not native Codex tools. Operation inputs come from `ops.load(name).describe()`; the driver owns parameter-to-build mapping, LLVM builds and experiment directories.

Inspect `eval/config.py` for the evaluation configuration schema. Invoke `evaluate(load_config(config_path), output_directory)` from `eval`, or `python -m eval.cli --config ... --output ...` with the toolkit on Python's import path. Supply project-specific build commands, tests, artifact paths and a workload such as:

```json
{"name": "artifact-size", "metric": "text_size", "artifact": "{build}/libexample.a"}
```

The size workload uses `llvm-size --format=sysv --radix=10` after builds and tests; configure `size_tool` if necessary. It takes no workload `argv`. Inspect the recorded section rows: the Berkeley `text` column is not a substitute for named `.text` sections. Give each evaluation and advisor invocation a new output directory under the scratch work directory. Update the corresponding scratch candidate record when it finishes; retain internal autotune trial results in scratch as they complete. Evaluation is search-time tooling, not a dependency of the delivered compilation script.

For a workload named `artifact-size` and variant named `candidate`, read `result["workloads"]["artifact-size"]["artifacts"]["candidate"]["bytes"]` only after checking `result["status"] == "completed"`, the `text_size` metric and correctness outcomes. Missing artifacts and failed evaluations are not zero-byte successes.

## Common errors

Before candidate experiments and after a build failure, work through the applicable items in the [common-error checklist](common-errors.md). Verify them against generated commands or failure evidence, and resolve failed checks before continuing affected candidates. Record checks and evidence in scratch; leave the checklist template unchanged.

## Search and experiment budget

One autotune invocation counts as one session experiment, regardless of how many configurations it explores internally. Internal trials, including rejected and repeated configurations, do not consume additional session experiments. A direct evaluation outside autotune counts as one experiment regardless of its parameter count or compiler decision count. Count an experiment after it produces a valid evaluation outcome. An outcome may be an improvement, no improvement, or a confirmed candidate-caused build or correctness failure.

Environment and integration failures consume no experiment budget: diagnose and repair missing tools, tool paths, unsupported option spellings, flag routing and driver errors, then retry the same logical experiment under the same candidate ID. Keep its intended hypothesis and search space unchanged except for necessary integration corrections. Store retry logs in fresh scratch directories and update the existing result. An interrupted autotune search may be resumed or restarted as part of that experiment; restarting it to recover from an integration failure is not another experiment. If repair is blocked, mark the item blocked and uncounted and explain the unused budget. Distinguish these failures from defects caused by the candidate itself using diagnostics or a control run; do not relabel a genuine negative result as an environment problem. A deliberate new hypothesis or search after a valid outcome counts separately.

Read-only analysis, baseline builds (including a matching unmodified LLVM control), diagnostics using unchanged baseline settings and final confirmation of the selected unchanged configuration are excluded. For example, one autotune call with 100 trials uses one experiment, leaving four calls or direct evaluations under a five-experiment limit.

Track the remaining experiment calls across scripts. Choose autotune's internal trial count independently, based on the screened space, sampling behavior and evaluation cost; never cap it to the remaining session experiment count. Favor coherent parameter and policy combinations, inspect changed compiler decisions, and revise hypotheses and search spaces from results. Do not attribute combined gains to individual changes without evidence. The session limit is an agent instruction, not a quota enforced by operation APIs.

After each autotune invocation, analyze the results before proceeding. If improvement is weak, investigate parameter relevance, value ranges and interactions, then use the evidence to adjust specific values or revise the search space. Follow "Run, evaluate and refine" in the [autotune reference](tools/autotune.md); changing seeds or adding random trials alone is not a substitute for analysis.

Continue evidence-driven experiments until the session budget is exhausted. An existing improvement, a completed autotune call or a plateau within one search space is not a stopping condition. With calls remaining, analyze unresolved decisions and choose a targeted value adjustment, a revised search space, or another enabled, applicable mechanism. Do not spend calls on known-invalid settings or purposeless repeats merely to fill the budget.

Stop early only if the user requests it or a concrete blocker prevents further valid experiments. Record the remaining budget, the blocker and the attempts to resolve it in scratch, and explain the early stop in the final response. A disappointing search result is not such a blocker. Final validation may confirm an interim best candidate, but does not replace continued exploration while budget remains.

## Deliver and validate

Prepare `run.py`, `llvm.patch` and any required `impl/` under the supplied staged bundle directory in scratch. Keep only compilation support in `impl/`. Return a final JSON response matching [the delivery schema](../templates/delivery.json), with `status`, `reason`, `config` and `candidates`. The launcher saves that response in scratch, writes its `config` and `candidates` into output JSON files, and copies the runtime files for a completed delivery. Do not write directly to the output directory.

The schema owns field names and types. Read it before preparing configuration or candidate records. Required but unused nullable fields are null; unused arrays are empty. `commands` contains the actual selected compiler flags. Configuration `parameters` holds named settings needed by custom implementation code, which must read that name/value array. A nonempty patch requires a local LLVM repository and build settings; copy `utils/llvm.py` to staged `impl/llvm.py`. Record the full LLVM commit and include new source files in the patch. An empty patch uses the configured compiler.

Include a `best_result` object in `config.json` with the selected `candidate_id`, metric `text_size`, `baseline_bytes`, `candidate_bytes`, `saved_bytes`, `reduction_percent`, correctness and final validation result. Compute savings from the confirmed delivered artifact and reference its existing candidate entry. If the baseline remains best, use a null candidate ID and zero savings. Use null for unavailable measurements and report incomplete validation honestly. This object summarizes the accepted output; `run.py` does not read it to compile.

Use [../templates/run.py](../templates/run.py) as a small compilation-only starting point. It reads configuration, uses the matching installed compiler for an empty patch, or applies the patch and builds LLVM using the configured `llvm.source_mode` (`isolated` by default, or `in_place` for an exclusively available clean checkout at the recorded commit) before compiling the project. Adapt it for the project's compiler tools or advisor integration as needed, placing supporting implementations in `impl/` when useful and keeping their parameters in configuration. Do not import `eval`, run tests, measure or copy artifacts, read candidate results, or repeat a search in this entry point. Native advisor policies execute inside the patched compiler; record any required selection flags in configuration.

After selecting the best accepted setup, write a draft `config.json` into the staged bundle and invoke its entry point from outside that directory with a fresh work directory. Use absolute external project/compiler/source paths, bundle-relative patch and implementation paths, and no scratch dependencies, so relocation to output preserves compilation. The final response must contain exactly the compilation settings tested in this draft, with the confirmed result summary. Run correctness checks and measurements separately against that build, leaving their artifacts and evidence in scratch. Confirm the selected result without changing its settings; keep the baseline if no candidate improves it. Record final validation in `config.best_result.validation`, not an extra history item. Report failures honestly and do not describe the best sampled result as a global optimum.

Stop session-owned experiment processes and remove disposable scratch builds when appropriate. Retain useful evaluation evidence under scratch; the delivered script must not depend on scratch files. Preserve project sources, shared toolchains and other sessions' files. Output contains the four delivery files and any required `impl/` code, with compilation products in the caller's work directory.

Return `status="completed"` with non-null `config` only after the staged bundle passes final validation. If delivery is blocked or unfinished, return `status="incomplete"` with the concrete reason and available candidate records; `config` may be null. An incomplete response or a failed Codex process is not published. Native schema constrains the final response structure; the launcher does not independently verify metrics, file semantics or compilation.
