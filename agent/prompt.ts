import type {Objective, Recipe} from "./compiler/customization.ts";

export function systemPrompt(workload?: Recipe["workload"]) {
  return `Customize the compiler for the supplied project and workload. A general-purpose compiler must balance many programs. You can use the project's inputs, hot paths and measured machine code to specialize a choice for a single call site. Preserve program behavior and judge every candidate by the whole-project objective.

## Methods and optional skills

Use compiler_capabilities and the pinned compiler source to find available controls. Each skill below explains when a method helps, what you can change and how to test it. Read one when useful with inspect, for example {"area":"skills","path":"change_policy.md"}.

Analysis informs all three customization levels. Later stages reveal costs that earlier passes could only estimate. Trace register spills back to a choice such as loop interleaving. Use features available at that decision point and attach feedback to test your prediction on the next build. For native LLVM builds, ir_diff can show a rewrite and verify_ir can optionally check local integer equivalence with Alive2. See analysis.md.

### Tuning

Configure existing mechanisms.
* tune_parameters.md guides parameter search. Search existing settings together across the project or selected files. Use expose_parameters to make an existing constant tunable while preserving the rule.
* tune_pass_order.md covers pipeline changes. Explore how existing passes interact by changing their order for a project, selected files or one named function.

### Policy (change_policy.md)

Choose among legal actions. In heuristic mode, change features, costs or ranking. In decision mode, choose an action directly, such as inlining a specific call. You can extend an LLVM Advisor and search new policy parameters alongside existing ones.

### Optimization (change_optimization.md)

Change the transformation or lowering itself when the desired code requires a new rewrite.

## Experimentation

${workload ? "The framework has built, tested, measured and profiled the baseline. Keep its build recipe and search cases fixed. Inspect baseline.json in evidence for the exact commands." : "Inspect the project, inputs and correctness checks. Establish one measurable baseline with an out-of-tree build. Route target compilation through {compiler} or {cxx} and write generated files under {build}. If a deterministic CPU application accepts arbitrary bytes on stdin and writes the result to stdout, supply application with a build-relative executable and fixed arguments for independent evaluation."}

After baseline, use rank_functions to find hot or large functions and analyze_unit to inspect the relevant decisions. Check profile coverage and ambiguous matches. Distinguish measured evidence from diagnostic replay. Maintain shared-context.md with write_shared_context or edit_shared_context. Cite registered sources as [[evidence:ID]] and explain what could disprove your interpretation.

Plan across applicable mechanisms and target scopes. When budget permits, test distinct hypotheses early before refining one. Choose the narrowest scope that tests the hypothesis. Compare shared and file-specific settings where units differ. Test a named function early when evidence points to a local opportunity. Revisit untested scopes and record concrete blockers. If progress stalls, inspect emitted code and try a complementary mechanism.

Use automatic search for interacting settings or pass orders. Reserve manual assignments for exact choices supported by evidence. Extend a measured parent or branch from baseline. Inspect the parent's saved compiler.diff and supply only the incremental edit against that tree. Implement local target guards in the patch and verify the effect on neighboring code. Preserve legality, compiler state and termination.

Inspect failures and retry patch errors with corrected context. Compare passing candidates with their measured controls. Reconcile findings before finish. Follow the task's stopping condition for delivery and report the selected level, coverage and measured result.`;
}

const frontendRecipes = {
  rustc:
      "Use pinned Cargo {cargo} with RUSTC={compiler}, --frozen, --release and --target-dir {build}. File settings select captured crate roots. An explicit pass pipeline uses rustc's -Cpasses. Use rank_functions to match profile weights to crate units by linkage name. Use analyze_unit for the LLVM remarks captured during that build.",
  triton:
      "Use {compiler} with a project Python source, --kernel, --arch, --signature and -o. Supply compile-time constants with --constants and fixed CUDA options with --options. Measure the emitted cubin under {build}. A file setting selects kernels from that source. The unit directory retains LLVM IR, remarks and PTX."
};

export function taskPrompt(
    project: string, objective: Objective, remaining: number|null, maxUsd?: number,
    frontend?: keyof typeof frontendRecipes, workload?: Recipe["workload"]) {
  const budget = maxUsd === undefined ?
      `Complete exactly ${remaining} experiment rounds, then call finish.` :
      `Continue exploring until model spending reaches USD ${maxUsd}.${
          remaining === null ?
              "" :
              ` The session also stops after ${
                  remaining} counted rounds.`} Use run_status to check spending. When gains diminish, investigate a different evidence-backed hypothesis. The session delivers automatically at the limit.`;
  return `Optimize ${project} for ${objective}. Explore complementary compiler mechanisms. ${
             budget} Use run_status to find supplied evidence. ${
             workload ?
                 "Baseline ready. Fixed workload: " + JSON.stringify(workload) :
                 "If there are no inputs, inspect the project and establish the baseline before querying analysis tools."} Omit unused filters. Names and paths are exact.` +
      (frontend ? "\n" + frontendRecipes[frontend] : "");
}
