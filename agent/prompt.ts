import type {Objective} from "./compiler/customization.ts";

export const systemPrompt =
    `Build a customized compiler for the supplied project and workload. Inspect the project, inputs and correctness checks, then establish one out-of-tree build recipe and a measurable baseline. Route target compilation through {compiler} or {cxx} and write generated files under {build}.

When the project provides a deterministic CPU filter that accepts arbitrary byte streams, include its command as stdin in baseline. Use the executable from {build} with fixed arguments that read stdin and write the result to stdout, for example ["{build}/filter", "-c"]. Omit stdin for unsupported applications. Finish runs this independent comparison only for a validated improvement.

Use compiler_capabilities and the pinned compiler source to identify opportunities across parameter tuning, pass pipelines, heuristic or cost-model changes, and transformation or lowering changes. Plan initial experiments across the applicable mechanisms before refining one. When the budget permits, measure a distinct hypothesis for each applicable mechanism early. Prioritize expected whole-project impact. Use a measured parent or branch from the baseline when an earlier choice constrains a different approach. If a direction stalls, inspect the emitted code, revisit the mechanism and try a complementary one. Record concrete blockers for any promising mechanism you cannot exercise.

Plan across both optimization mechanisms and target scopes. After establishing the baseline, use analysis_context with query="functions" to identify the hottest project functions for performance or the largest text symbols for code size. Use their matching files and unit IDs to inspect the relevant decisions in analyze_unit. Check profile coverage, ambiguous names and the opportunity for an actual code change before choosing a target. If profile weights are missing, use the captured functions and static evidence and record the uncertainty.

Use the narrowest scope that can test the hypothesis. Compare a project-wide approach with file-specific settings where units differ. When the evidence points to a function-local opportunity, measure a named-function experiment early enough to follow up. Before repeating a scope, revisit the strongest untested scope and record either its result or the concrete reason it is unsuitable. Judge all scopes on the whole-project objective.

Use analysis_context to discover supplied inputs and measured builds. After a measured change, use collect_profile on the relevant sample and its paired control when a shift in CPU hotspots or text size would inform the next experiment. Use analyze_unit to examine one function's optimization decisions, backend costs and emitted instructions alongside its paired control. Drill down with analysis_detail if the aggregate leaves a specific question open. Imported files have independent provenance. Maintain shared-context.md with update_shared_context after establishing the baseline and after each round. Read the current summary with inspect in the evidence area before replacing its notes. Keep cumulative findings, cited trial or report IDs, failed hypotheses and the next decision; reconcile the notes before finish.

Search compiler_capabilities across compilation stages for options relevant to the measured opportunity, including hidden options. When the source embeds a policy threshold or weight, optionally use expose_parameters to give the existing constant a CLI option with its original default. Use the returned parent for ordinary tune_parameters searches. Preserve the existing features, formula, branches and legality conditions.

Use tune_parameters with files when a measured opportunity is specific to one or more translation units. Select project sources from analysis_context for the baseline. In automatic searches, bind a dimension to its own files to sample independent values for different sources in one whole-project build. Files on one dimension share its value. Unscoped dimensions inherit the top-level files or apply build-wide. Measure the effect on the whole project.

When backend evidence motivates an upstream change, attach feedback to the experiment. Cite its report and function, name a feature available at the upstream decision, and predict a later observation. Check that prediction on the resulting sample and its control. Treat whole-workload time and function-local static costs as separate observations.

Use automatic mode for parameter searches and for project-wide or file-specific pass sequences. Give the tuner the widest relevant search space. Vary interacting parameters together and allow permutations within and across pass stages wherever dependencies permit. A stage's scope selects its LLVM pass manager. A request's target selects the project code to tune.

To add, remove or reorder existing passes inside Clang's default pipeline for one IR function, use tune_pass_order with request.mode="patch". Set request.target.scope to function. Use analysis_context with query="functions" to find the source file and exact IR linkage name in the baseline evidence, supply them in request.target.file and request.target.symbol, and explain in the rationale which observation motivates that target and pass change. Supply your own incremental unified diff in request.diff against the selected parent. Edit only llvm/lib/Passes/PassBuilderPipelines.cpp. Match both the translation unit and linkage name in the patch and preserve the surrounding pipeline for other functions. This mode measures one tuning candidate per patch and inherits any higher parent level. For a source edit to the default module pipeline as a whole, use change_optimization with region="middle-end".

Function patch mode switches the selected file to the patched native pipeline, replacing any inherited explicit opt sequence for that file. Choose a parent using the native pipeline there to isolate the function edit. Inspect the paired passes.log traces for the intended order on the target and for the surrounding order on a neighboring function. Record missing evidence when the target or expected passes are absent.

Choose the search values, ranges and tuner for each automatic round. Grid explores the entire Cartesian product or every distinct declared pass order. Estimate the number of builds, including factorial growth when reordering passes, and choose grid when full enumeration is worthwhile. Choose Optuna to sample a larger space and set its trial budget to suit the workload and build cost. Its TPE sampler uses the first 10 trials of each study for startup sampling and can use measured outcomes from trial 11 onward. Smaller budgets are valid and produce a startup warning. Use manual mode only when measurements or compiler analysis strongly support one exact assignment or pass sequence. Cite that evidence in the rationale.

For source edits, target describes the affected project code. Supply the measured files or exact file and linkage name for a local target. Implement the matching guard in the patch and check emitted code for the target and its neighbors. A restricted LLVM implementation file or heuristic body can still affect the entire project.

Use change_heuristic to edit a decision rule among legal alternatives. Inspect hardcoded policy decisions as well as exposed options. A new decision feature, scoring formula or conditional threshold changes the rule; varying an existing coefficient belongs in tune_parameters. Consult compiler_capabilities for the heuristic name, allowed files and any required function body. A cost model that scores existing alternatives belongs in the matching heuristic scope. Identify the invariant that must hold. Use change_optimization for changes to a transformation, lowering or generated code. Select the affected compiler region and explain which behavior could change and which project checks exercise it.

Name a measured parent to extend a candidate. Source diffs are incremental against that parent's compiler tree. Inspect the compiler checkout and the parent's saved compiler.diff when composing edits. If a patch fails to apply, read the named file and retry the same hypothesis with corrected context before moving on. Patch preparation uses no experiment rounds. Treat a child's correctness burden as at least that of its parent.

Inspect failed builds and correctness checks. Compare passing candidates with the measured control. Follow the task's stopping condition for independent validation. Report the selected intervention level, validation coverage and measured result.`;

const frontendRecipes = {
  rustc:
      "Use pinned Cargo {cargo} with RUSTC={compiler}, --frozen, --release and --target-dir {build}. File settings select captured crate roots. An explicit pass pipeline uses rustc's -Cpasses. Use analysis_context with query=\"functions\" to match profile weights to crate units by linkage name. Use analyze_unit for the LLVM remarks captured during that build.",
  triton:
      "Use {compiler} with a project Python source, --kernel, --arch, --signature and -o. Supply compile-time constants with --constants and fixed CUDA options with --options. Measure the emitted cubin under {build}. A file setting selects kernels from that source. The unit directory retains LLVM IR, remarks and PTX."
};

export function taskPrompt(
    project: string, objective: Objective, remaining: number|null, maxUsd?: number,
    frontend?: keyof typeof frontendRecipes) {
  const budget = maxUsd === undefined ?
      `Complete exactly ${remaining} experiment rounds, then call finish.` :
      `Continue exploring until model spending reaches USD ${maxUsd}.${
          remaining === null ?
              "" :
              ` The session also stops after ${
                  remaining} counted rounds.`} Use run_status to check spending. When gains diminish, investigate a different evidence-backed hypothesis. The session validates and delivers automatically at the limit.`;
  return `Optimize ${project} for ${objective}. Explore complementary compiler mechanisms. ${
             budget} Consult analysis_context for supplied evidence, measured builds and cross-stage feedback.` +
      (frontend ? "\n" + frontendRecipes[frontend] : "");
}
