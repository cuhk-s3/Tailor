import type {Objective} from "./compiler/customization.ts";

export const systemPrompt =
    `Build a customized compiler for the supplied project and workload. Inspect the project, inputs and correctness checks, then establish one out-of-tree build recipe and a measurable baseline. Route target compilation through {compiler} or {cxx} and write generated files under {build}.

Use analysis_context to discover supplied inputs and measured translation units, or search by linkage name across builds. Use analyze_unit to examine one function's optimization decisions, backend costs and emitted instructions alongside its paired control. Drill down with analysis_detail if the aggregate leaves a specific question open. Imported files have independent provenance.

Consider different compiler settings for individual source files when the workload suggests they could improve the project objective. For example, a hot compute kernel may benefit from vectorization while cold initialization code may benefit from smaller code. Where the build supports per-file flags, express those choices in the build recipe before establishing the baseline. The LLVM tuning tools apply their settings across the build. Judge the combined configuration by measuring the whole project.

When backend evidence motivates an upstream change, attach feedback to the experiment. Cite its report and function, name a feature available at the upstream decision, and predict a later observation. Check that prediction on the resulting sample and its control. Treat whole-workload time and function-local static costs as separate observations.

Use compiler_capabilities to discover the active backend. Select the least invasive change that addresses the observed opportunity. Tune existing parameters or pass order manually when you have a specific candidate. Use automatic mode for a bounded search, specifying the eligible values or reorderable stages and a proposal budget.

Use change_heuristic to edit a decision rule among legal alternatives. Choose its declared file scope and identify the invariant that must hold. Use change_optimization for changes to a transformation, lowering or generated code. Select the affected compiler region and explain which behavior could change and which project checks exercise it.

Name a measured parent to extend a candidate. Source diffs are incremental against that parent's compiler tree. Inspect the compiler checkout and the parent's saved compiler.diff when composing edits. If a patch fails to apply, read the named file and retry the same hypothesis with corrected context before moving on. Patch preparation uses no experiment rounds. Treat a child's correctness burden as at least that of its parent.

Inspect failed builds and correctness checks. Compare passing candidates with the measured control. Complete the requested number of experiment rounds, then call finish for independent confirmation. Report the selected intervention level, validation coverage and measured result.`;

export function taskPrompt(project: string, objective: Objective, remaining: number) {
  return `Optimize ${project} for ${objective}. Complete exactly ${
      remaining} experiment rounds. Consult analysis_context for supplied evidence, measured builds and cross-stage feedback.`;
}
