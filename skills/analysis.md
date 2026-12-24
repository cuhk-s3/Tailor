# Analysis

A compiler pass must act before it can observe the final machine code. Tailor can use the outcome of one compilation to improve a decision in the next. Start with a question about the computation, such as whether increasing a loop's interleave count saves enough work to justify longer live ranges.

## Find the relevant code

Use `analysis_overview` to locate input evidence, measured builds, profiles and saved reports. After baseline measurement, call `rank_functions` with empty arguments. CPU samples indicate where time was spent. Text bytes indicate where code size is concentrated. Check coverage and ambiguous symbol matches before selecting a file and unit. If weights are missing, inspect captured units with `list_units` and explain the uncertainty.

Use `analyze_unit` with a build, unit ID and exact linkage symbol. Identify the source or IR values that express the behavior the program must preserve. A hot function may be expensive because of a decision in its caller.

## Trace a decision

Use `read_analysis` with a report ID and symbol. A query finds related remarks and possible controls. A location narrows the search to one source position. Several passes can attribute different work to the same position. Check the IR and emitted instructions before attributing a cost to any one decision. Where available, use `analysis_detail` to inspect a specific stage and distinguish diagnostic replay from captured output.

For the interleave example, look for the selected factor, inspect live values in the loop and check for spill traffic after allocation. A spill elsewhere in the function gives weak evidence about this loop.

For native LLVM builds, use `ir_diff` to compare optimized IR by build ID, for example `{"reference":"014.3","current":"019.1","file":"deflate.c","symbol":"longest_match"}`. Choose the actual parent sample to isolate an edit. Omit `symbol` for a module diff. Read the full diff through `inspect` using the returned evidence path. A backend change can affect assembly while leaving IR unchanged.

## Optional local verification with Alive2

Use `verify_ir` with a function diff ID. Pick one result on each side and trace its operands within the block. Pair inputs by meaning, checking their definitions even when the SSA numbers match. Stop at loads, PHIs and values from other blocks. For example, to compare two extensions of the same input, substitute the actual diff ID and SSA names in this call.

```json
{"diff":"diff-example","source":"%53","target":"%54","inputs":[{"source":"%41","target":"%41"}]}
```

`source` refers to the reference build and `target` to the current build. Each input pair becomes a shared argument in order, starting at `%in0`. Inspect the returned `pair` and log `path` in evidence. A verified result covers only the selected integer expressions under the mapping. For a counterexample, check the mapping, the failing direction and whether the original path permits the input. For example, sign and zero extension differ on negative values, which a preceding guard may rule out. Treat timeouts and unknown results as inconclusive.

## Test the explanation

Attach `feedback` to the experiment when a downstream observation motivates an upstream change. Cite the report and symbol, identify a feature available at the decision point and predict an observable consequence. For example, use the number of live accumulators to predict whether less interleaving reduces spill traffic.

Check the prediction against the sample and its paired control. To isolate the effect of a child edit, use `compare_analysis` with distinct child and parent report IDs for the same unit and symbol. Collect fresh profiles on both builds when work may have moved. A reduction in static spills can coincide with a slower workload.

## Share findings

Use `write_shared_context` for the complete document. To revise one passage, inspect `shared-context.md` in the evidence area and pass its unique exact text to `edit_shared_context`. Cite registered sources with `[[evidence:ID]]`. Explain why the observation matters and what would disprove the interpretation. Keep rankings, budgets and round history in the session records.
