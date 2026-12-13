# Compiler optimization

## Task

Generate a project-specific compiler using LLVM for the objective selected by the session. Preserve the project's required behavior and public interfaces. Deliver a reproducible bundle with one configuration and one compilation-only entry point so the user can rebuild the project outside the agent session.

## Method selection

Use the project, toolkit path, output directory, scratch directory, experiment limit and enabled tools supplied by the session. If tools are unspecified, all operations listed by `ops.available()` are enabled. Read only the applicable tool guides before using them:

* `autotune`: [parameter search](tools/autotune.md).
* `inlining`, `regalloc`, `eviction`: [advisor policies](tools/advisor.md), applying the shared guidance only to enabled advisor operations.
* `cost_model`: [estimate the profitability of existing legal transformations](tools/cost-model.md).
* `llvm_patch`: [implement LLVM transformations in the mid-end or backend](tools/llvm-patch.md).

The enabled tools define the permitted optimization mechanisms, including direct implementations outside `ops`. With `autotune`, search exposed settings and existing pass pipelines. Each advisor may change its named decision policy and the estimates local to that policy. With `cost_model`, change profitability estimates while preserving the available rewrites, their legality checks and their implementation. Baseline compilation, diagnostics, evaluation, environment repair and delivery are available for every selection. Necessary integration flags are allowed without enabling general flag tuning.

`llvm_patch` permits general LLVM source changes. Use its initial experiment to implement a new or extended rewrite when the evidence supports one. A rewrite can include its own cost calculation. When an experiment changes only a cost estimate or advisor policy, prefer the corresponding specialized tool if enabled. In the candidate's `methods`, record the enabled operations used. In its `rationale`, identify the rewrite, estimate or policy that actually changed. Searching flags or existing pass pipelines alongside a patch also requires `autotune`.

Plan initial experiments across enabled, applicable mechanisms before repeatedly refining one approach. Reserve an initial experiment for each when the budget permits, then deepen promising directions. Disabled tools need no feasibility investigation, experiment reservation or blocker explanation. Record concrete blockers for enabled tools and revisit them when resolved.

After the initial experiments, compare measured gains, local regressions, evaluation cost and unresolved hypotheses to choose where to invest the remaining budget. Carry forward the best validated configuration while testing complementary changes.

When `cost_model` is enabled, reserve an initial source-level experiment when assembly evidence identifies a relevant cost-model change and the matching LLVM source can be built. Tuning exposed cost coefficients can inform that experiment but does not satisfy it. Once a source or build blocker is resolved, reconsider the reserved experiment before spending the remaining budget on parameter refinements. If source-model changes are inapplicable, record the investigated cost terms and concrete reason; cheaper flag tuning alone is not a reason to skip it.

## Shared context and trial directories

Read the input manifest in `shared_context/inputs.json` and record findings under `shared_context/findings/`. Inspect the supplied inputs and accumulated findings before selecting a hypothesis. Publish reusable observations from baseline analysis and trials with their stage, subject, build conditions and links to the underlying evidence. Cite the relevant findings in the next trial's analysis and distinguish predictions from measured effects.

Register a pending candidate with `trial = utils.session.record_candidate(work_dir, candidate)` before starting it. Use the returned directory for its analysis, scripts, patch, command logs, builds and measurements. Give each evaluation, repair attempt and internal autotune sample its own subdirectory when it needs fresh output. Write shared drivers and controls under `baseline/` and final confirmation under `validation/`. Keep the session root for launcher files and the live candidate history.

Update the candidate through the same function and ID on completion, interruption or retry. Follow the candidate shape in [the delivery schema](../templates/delivery.json). Use named parameters for flags, trial count, seed and search space. Record unavailable measurements as null and mark pending, interrupted or infrastructure-blocked experiments without valid outcomes uncounted. Return the live `candidates.json` array in its recorded order in the final response.

## Establish the baseline

Inspect the project, build instructions, tests and target requirements. Configure the baseline and workload specified by the objective guide. Verify the actual compiler commands and record the compiler version, source revision, target and build settings.

Build and test the baseline before searching. Keep it fixed, and preserve matching functionality, target compatibility, dependencies, exported symbols, debug/stripping policy and packaging across variants. Use fresh build directories to avoid stale objects. Analyze the supplied project from its own evidence rather than adopting historical candidates as defaults.

## Analyze opportunities

Use baseline measurements to identify relevant functions. Inspect their source, IR and assembly with the actual compilation settings. IR comparisons across optimization levels can reveal structural differences. Check for `optnone` in unoptimized IR and use pass diagnostics to attribute changes.

Collect remarks with `-fsave-optimization-record`. Inspect pass changes with `-print-changed=diff-quiet` or `-print-before`/`-print-after`, narrowing output with `-filter-print-funcs` and, for changed-IR reports, `-filter-passes`. Pass LLVM options through Clang with `-mllvm`. In `opt`, `-debug-pass-manager` shows execution order rather than optimization reasoning.

Use targeted `-debug-only` logs only when the compiler supports them, typically in a build with assertions enabled. Otherwise use remarks, IR and matching LLVM source. Diagnostic coverage is incomplete; absent remarks do not prove that an option is irrelevant.

Use the evidence to screen parameters, ranges and policies. When `autotune` is enabled, favor a broad supported autotune space and explore before fixing concrete values; direct selection requires high-confidence evidence as described in the "Choose the space" section of the [autotune reference](tools/autotune.md). Record affected code, the decision being changed and expected outcomes. Distinguish legality restrictions from profitability thresholds. Verify predicted effects against the selected metric. Confirm extracted examples in the complete project and retain reproducible commands for probes.

## Connect to evaluation

Add the supplied toolkit path to `sys.path` in the project-specific driver before importing `ops` and `eval`. These are Python interfaces, not native Codex tools. Operation inputs come from `ops.load(name).describe()`; the driver owns parameter-to-build mapping, LLVM builds and experiment directories.

Invoke `evaluate(load_config(config_path), output_directory)` from `eval`, or run `python -m eval.cli --config ... --output ...` with the toolkit on Python's import path. Supply project-specific builds, tests and the workload from the selected objective guide. Use a fresh output directory for each evaluation. Read a score only after the evaluation completes and correctness checks pass.

## Common errors

Before candidate experiments and after a build failure, work through the applicable items in the [common-error checklist](common-errors.md). Verify them against generated commands or failure evidence, and resolve failed checks before continuing affected candidates. Record checks and evidence in scratch; leave the checklist template unchanged.

## Search and experiment budget

One autotune invocation counts as one session experiment, regardless of how many configurations it explores internally. Internal trials, including rejected and repeated configurations, do not consume additional session experiments. A direct evaluation outside autotune counts as one experiment regardless of its parameter count or compiler decision count. Count an experiment after it produces a valid evaluation outcome. An outcome may be an improvement, no improvement, or a confirmed candidate-caused build or correctness failure.

Environment and integration failures consume no experiment budget: diagnose and repair missing tools, tool paths, unsupported option spellings, flag routing and driver errors, then retry the same logical experiment under the same candidate ID. Keep its intended hypothesis and search space unchanged except for necessary integration corrections. Store retry logs in fresh subdirectories of the same trial and update the existing result. An interrupted autotune search may be resumed or restarted as part of that experiment; restarting it to recover from an integration failure is not another experiment. If repair is blocked, mark the item blocked and uncounted and explain the unused budget. Distinguish these failures from defects caused by the candidate itself using diagnostics or a control run; do not relabel a genuine negative result as an environment problem. A deliberate new hypothesis or search after a valid outcome counts separately.

Read-only analysis, baseline builds (including a matching unmodified LLVM control), diagnostics using unchanged baseline settings and final confirmation of the selected unchanged configuration are excluded. For example, one autotune call with 100 trials uses one experiment, leaving four calls or direct evaluations under a five-experiment limit.

Track the remaining experiment calls across scripts. Choose autotune's internal trial count independently, based on the screened space, sampling behavior and evaluation cost; never cap it to the remaining session experiment count. Favor coherent parameter and policy combinations, inspect changed compiler decisions, and revise hypotheses and search spaces from results. Do not attribute combined gains to individual changes without evidence. The session limit is an agent instruction, not a quota enforced by operation APIs.

After each autotune invocation, analyze the results before proceeding. If improvement is weak, investigate parameter relevance, value ranges and interactions, then use the evidence to adjust specific values or revise the search space. Follow "Run, evaluate and refine" in the [autotune reference](tools/autotune.md); changing seeds or adding random trials alone is not a substitute for analysis.

Continue evidence-driven experiments until the session budget is exhausted. An existing improvement, a completed autotune call or a plateau within one search space is not a stopping condition. With calls remaining, analyze unresolved decisions and choose a targeted value adjustment, a revised search space, or another enabled, applicable mechanism. Do not spend calls on known-invalid settings or purposeless repeats merely to fill the budget.

Stop early only if the user requests it or a concrete blocker prevents further valid experiments. Record the remaining budget, the blocker and the attempts to resolve it in scratch, and explain the early stop in the final response. A disappointing search result is not such a blocker. Final validation may confirm an interim best candidate, but does not replace continued exploration while budget remains.

## Deliver and validate

Prepare `run.py`, `llvm.patch` and any required `impl/` under the supplied staged bundle directory in scratch. Keep only compilation support in `impl/`. Return a final JSON response matching [the delivery schema](../templates/delivery.json), with `status`, `reason`, `config` and `candidates`. Follow the session instructions for handing the response to the launcher. The launcher writes its `config` and `candidates` into output JSON files and copies the runtime files for a completed delivery. Do not write directly to the output directory.

The schema owns field names and types. Read it before preparing configuration or candidate records. Required but unused nullable fields are null; unused arrays are empty. `commands` contains the actual selected compiler flags. Configuration `parameters` holds named settings needed by custom implementation code, which must read that name/value array. A nonempty patch requires a local LLVM repository and build settings; copy `utils/llvm.py` to staged `impl/llvm.py`. Record the full LLVM commit and include new source files in the patch. An empty patch uses the configured compiler.

Record the selected metric, baseline and confirmed candidate measurements, savings, percentage reduction, correctness and final validation in `config.best_result`. Reference the accepted candidate ID. If the baseline remains best, use a null candidate ID and zero savings.

Use [../templates/run.py](../templates/run.py) as a small compilation-only starting point. It reads configuration, uses the matching installed compiler for an empty patch, or applies the patch and builds LLVM using the configured `llvm.source_mode` (`isolated` by default, or `in_place` for an exclusively available clean checkout at the recorded commit) before compiling the project. Adapt it for the project's compiler tools or advisor integration as needed, placing supporting implementations in `impl/` when useful and keeping their parameters in configuration. Do not import `eval`, run tests, measure or copy artifacts, read candidate results, or repeat a search in this entry point. Native advisor policies execute inside the patched compiler; record any required selection flags in configuration.

After selecting the best accepted setup, write a draft `config.json` into the staged bundle and invoke its entry point from outside that directory with a fresh work directory. Use absolute external project/compiler/source paths, bundle-relative patch and implementation paths, and no scratch dependencies, so relocation to output preserves compilation. The final response must contain exactly the compilation settings tested in this draft, with the confirmed result summary. Run correctness checks and measurements separately against that build, leaving their artifacts and evidence in scratch. Confirm the selected result without changing its settings; keep the baseline if no candidate improves it. Record final validation in `config.best_result.validation`, not an extra history item. Report failures honestly and do not describe the best sampled result as a global optimum.

Stop session-owned experiment processes and remove disposable scratch builds when appropriate. Retain useful evaluation evidence under scratch; the delivered script must not depend on scratch files. Preserve project sources, shared toolchains and other sessions' files. Output contains the four delivery files and any required `impl/` code, with compilation products in the caller's work directory.

Return `status="completed"` with non-null `config` only after the staged bundle passes final validation. If delivery is blocked or unfinished, return `status="incomplete"` with the concrete reason and available candidate records; `config` may be null. An incomplete response or a failed Codex process is not published. Native schema constrains the final response structure; the launcher does not independently verify metrics, file semantics or compilation.
