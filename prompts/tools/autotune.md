# Find a project-specific compiler configuration

Compiler defaults serve many workloads and targets, but they may not give the best code size or runtime for a particular project. Parameters also interact, so choosing their values independently can miss useful combinations. Autotune explores these combinations, while the agent decides which parameters to include and interprets the results.

## Objective and scope

Find a validated configuration for the project's selected objective. Search compiler flags, pass-specific parameters, pass enablement and supported pipeline choices, including pass ordering and repetition. Do not restrict tuning to numeric thresholds. Parameter tuning is coarse-grained: a shared setting may help some code patterns and harm others. When enabled, [cost-model changes](cost-model.md) can address distinctions that exposed parameters cannot express. API details belong in the [operation contract](../../docs/implementations/autotune.md).

## Investigate compiler parameters

Discover supported parameters across the active compilation pipeline, using compiler options, LLVM source, optimization remarks, IR and assembly. Identify the decisions each parameter controls and which passes actually run. For pipeline changes, check pass dependencies, valid ordering and compatibility with the surrounding compilation stages. Screen for relevance, valid ranges and compatibility rather than relying on a familiar shortlist or copying previous winning settings.

## Choose the space

Include as many relevant parameters and plausible values as practical. Specifying a broader space is inexpensive; the agent's primary job is screening, and autotune should explore the values and interactions. Include baseline values and the baseline pipeline, represent supported pass or pipeline choices as categorical alternatives, and keep target, ABI and correctness constraints fixed. Screen pipeline candidates using optimization evidence rather than generating arbitrary pass permutations. 

Explore before fixing a value unless project-specific evidence gives high confidence in that choice. Carry forward the best validated configuration as the starting point for complementary searches, making explicit which settings are retained and which are reopened. 

## Run, evaluate and refine

Choose enough internal trials for the space and observed sampling behavior, including exploration beyond sampler initialization. One autotune search counts as one session experiment; its internal trials are independent of the session limit. Do not turn the remaining experiment budget into the trial count.

Review each flag for changes to language semantics, ABI and required target features. Record the controls and differential inputs used to check the resulting binary. Evaluate complete configurations against the fixed baseline and confirm that the intended settings and pass pipeline affect the measured build. A standalone pass experiment is meaningful only when its output reaches the final artifact; preserve the selected pipeline in the delivered compilation setup. Repair environment or integration failures within the same experiment before continuing; they are not evidence against the sampled parameters.

Inspect the results before searching again. If gains are weak, check inactive or missing parameters, range boundaries, repeated samples and harmful interactions using optimization diagnostics and assembly. Then adjust specific values, revise ranges or change the parameter set. Increase trials when evidence indicates insufficient sampling; changing seeds or adding random trials alone is not an analysis.

Preserve the best validated result and inspect local regressions alongside the overall metric. Follow the [shared workflow](../optimize.md) for stopping rules, recording and delivery; a plateau in one space does not exhaust the session budget.
