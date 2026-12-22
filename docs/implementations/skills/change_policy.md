# Change policy

A general-purpose compiler estimates profitability across many workloads. For one project you can observe the consequences of a choice, repeat the compilation with a different choice and measure the result. Use this method when the compiler already has a suitable legal action but chooses poorly. Name the policy and describe the evidence that could distinguish a better choice.

## Choose the level of intervention

Use `mode="heuristic"` when a pattern recurs across decisions. Change the features, scoring formula, threshold conditions or ranking. For example, if inlining exposes repeated simplifications in a hot caller, identify which argument properties predict those simplifications. Check that the features are available when the inliner runs.

Use `mode="decision"` when the evidence supports a particular action. For a specific call site, you can bypass a profitability estimate and recommend inlining directly after checking eligibility. For register allocation, you might prefer a particular legal eviction candidate in a hot function. Verify interference constraints, allocator bookkeeping and progress guarantees. The two modes describe intent and share the same execution path.

## Find the decision point

Inspect the pinned source for where legal alternatives are generated, ranked and committed. Trace the caller as well as the cost model. An LLVM Advisor may already receive the context you need. You can implement or extend an Advisor, including a virtual interface, and update its callers and implementations together. Check the active implementation for the selected pipeline and target.

Declare every affected compiler region in `regions`. The project `target` records intended scope. Implement the guard in the patch. For a call site, distinguish the caller, callee and relevant context when the same pair occurs more than once. If the match is ambiguous, preserve the original behavior. Inspect a neighboring decision to check the reach of the edit.

## Decide what to search

A direct choice can test a hypothesis without adding any parameters. When the rule is plausible but its strength is uncertain, expose an LLVM option in the patch and declare its numeric or boolean default in `parameters`. Without `search`, Tailor measures one configuration with the declared defaults.

For example, a new cost factor can interact with an existing threshold. These fields explore both in one trial.

```json
{
  "parameters": [{"name":"project-cost-factor","defaultValue":1}],
  "search": {"tuner":"grid","space":[
    {"name":"project-cost-factor","values":[0.65,1,1.25]},
    {"name":"inline-threshold","values":[100,200]}
  ]}
}
```

The patched compiler must advertise the new names in hidden help. Samples share a build. The winner's descendants inherit its settings and option catalog. Use the search guidance in `tune_parameters.md` for larger spaces. If only an existing coefficient needs tuning, use `tune_parameters` directly or expose the constant with `expose_parameters`.

Check both the decision and its predicted downstream effect. A successful inline can still increase spills or code size enough to lose on the whole workload.
