# Design project-specific advisor policies

LLVM's default heuristics make decisions across many workloads; their rules may miss distinctions that matter for a particular project. Design a C++ policy inside LLVM that uses the program context to make better decisions. The agent writes and evaluates the policy offline; the compiled policy runs during compilation.

## Objective and scope

Modify only enabled decisions: [inlining](../../docs/implementations/inlining.md), [allocation priority](../../docs/implementations/regalloc.md) or [eviction](../../docs/implementations/eviction.md). These operations build source patches through the shared LLVM build interface. They have different native decision interfaces; inspect the selected LLVM revision before editing.

Advisor work changes how an action is chosen. [Cost-model work](cost-model.md) changes what a transformation is estimated to cost. A policy can contain its own estimates, so these concerns overlap; advisor selection permits the estimates needed by that policy. Changes to shared cost models outside that decision require `cost_model`.

## Investigate compiler decisions

Start from assembly, disassembling the baseline where useful. Connect calls, code expansion, spills, reloads and copies to optimization remarks, IR/MIR and the LLVM code that made the decision. Inspect both accepted and rejected opportunities, and identify cases where the default rule treats materially different contexts alike.

Determine which information is available at the decision point: call sites, caller/callee bodies, loop and profile analyses, live intervals, interference and target constraints as applicable. Derive useful features directly from this context. Final assembly informs the hypothesis; it is not an input available before code generation.

## Design and implement the policy

Express the hypothesis as C++ decision logic, modifying the existing advisor or adding a selectable implementation with its factory and pipeline wiring. Use context-dependent conditions, scores or decision rules where justified; changing an exposed global flag alone is parameter tuning. Preserve mandatory decisions, legality checks and allocator invariants. Fall back to the default heuristic outside the supported cases, and avoid project-name checks or memorized decision sequences.

Keep the policy small and explain which observed distinction each rule captures. Use only analyses valid at that compilation stage, account for feature-computation cost, format the patch and add focused LLVM regression tests. When `autotune` is enabled, expose meaningful coefficients as compiler options and search them after defining the policy; changing policy structure requires rebuilding LLVM.

## Evaluate and refine

Build the patch and an unmodified control from the same LLVM revision and build settings. Compile the project using the returned tools and any required policy-selection flags. Verify through remarks, counters or targeted diagnostics that the new decision code executes and affects the measured artifact; a successful compiler build alone is insufficient.

Compare changed decisions and resulting assembly with the hypothesis, check correctness, and measure the selected objective under consistent conditions. Inspect local regressions even when the overall result improves. Refine the contextual rule from that evidence and carry forward the best validated setup. Follow the [shared workflow](../optimize.md) for experiment accounting and delivery; the accepted policy belongs in `llvm.patch`, with selection flags and exposed parameters in `config.json`.
