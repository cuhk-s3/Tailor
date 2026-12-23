# Compiler customization

The agent plans early experiments across applicable mechanisms, then uses whole-project gains and local code evidence to decide which directions to refine. A backend supplies the compiler's parameter domains, pass vocabulary, editable source scopes, build procedure and measurement implementation. Use `compiler_capabilities` to inspect its catalog. LLVM supplies the native C/C++ implementation.

## Tuning

Within a tuning experiment, the agent normally delegates search to a tuner. It selects interacting parameters and gives each a broad range or discrete choices supported by the workload and compiler. For pass ordering, the agent declares which stages and pass lists can be reordered. Every permutation preserves pass membership and pass-manager nesting.

The agent chooses the search space for each round. Grid explores the full Cartesian product of parameter values or every distinct declared pipeline. Omit `budget` for grid. A grid request that supplies it still runs the full search. Optuna accepts a positive trial budget and stops when it reaches the budget or exhausts the space. TPE uses the first 10 completed or pruned trials in each study for startup sampling. A study ending within startup returns a warning with the tool result. For example, Optuna can sample combinations of two inlining thresholds specified as inclusive integer ranges with positive steps.

```json
{"rationale":"Explore how general and cold call-site thresholds interact on this workload","request":{"mode":"automatic","tuner":"optuna","budget":32,"space":[{"name":"inline-threshold","min":0,"max":500,"step":10},{"name":"inline-cold-callsite-threshold","min":0,"max":100,"step":5}]}}
```

For a hardcoded numeric or boolean policy value, optionally call `expose_parameters` with the measured parent, rationale, existing LLVM source files, new option names and original defaults, and an incremental diff. Keep the decision rule, types and legality checks intact. Existing options in the pinned compiler's hidden help can be tuned directly. The LLVM backend checks the declared file scope, runs the project checks with the options unset, discovers the new options in the patched compiler and repeats the project checks with the declared defaults passed explicitly. For code size both configurations must reproduce the parent's measured text size. These checks cover the frozen project and do not prove semantic equivalence for other inputs.

The tool returns a prepared parent ID. Use it in `compiler_capabilities` to inspect the additional options and in `tune_parameters` to start a manual, Grid or Optuna search. Preparation uses no experiment round and does not compete for selection. Descendants inherit the options and cumulative diff. Sibling branches retain their own catalog. The measured compiler is reused for subsequent samples of the same patch. The delivered `result.json` records preparation IDs, their parents and the declared defaults for tracing trial ancestry.

Use `compiler_capabilities` to search parameter domains. Omit `parent` or pass `baseline` for the original compiler. The default scope `all` includes every stage.

For either parameter tuning mode, the top-level `files` array supplies the default sources for assignments. Select sources from `list_units` with `build` set to `baseline`. Use project-relative paths or the catalog's `{project}/` spelling. Omit `files` to tune build-wide settings. For example, this trial varies loop unrolling in the decoder and measures the whole project.

```json
{"rationale":"Measure decoder loop unrolling","files":["inflate.c"],"request":{"mode":"automatic","tuner":"grid","space":[{"name":"unroll-threshold","min":0,"max":300,"step":20}]}}
```

An automatic search dimension can specify its own `files` in place of the top-level default. All files on that dimension receive one sampled value. Give disjoint file groups separate dimensions for the same parameter to vary them independently. Each grid point or Optuna trial builds and scores the entire combination once. A build-wide dimension can supply a default that a file dimension overrides. Assigning the same parameter twice to the same file is rejected before the round starts.

```json
{"rationale":"Explore encoder and decoder unrolling together","request":{"mode":"automatic","tuner":"optuna","budget":24,"space":[{"name":"unroll-threshold","files":["deflate.c"],"values":[40,80,120,160]},{"name":"unroll-threshold","files":["inflate.c","inffast.c"],"values":[20,40,60,80,100,120]}]}}
```

File settings follow the measured parent into child trials and the delivered compiler. For each selected native object job, Clang receives framework defaults, recipe arguments, global tuning arguments and file tuning arguments in that order. A file assignment replaces the global assignment for the same parameter name. Use options that preserve the native compile job. Linking uses the build-wide settings.

Pass-order search counts distinct serialized pipelines. Repeated passes and equivalent stage orders count once. Manual and automatic requests accept a `target`. The default `{"scope":"project"}` sets the shared pipeline. A file target selects baseline translation units by source path. Each selected file's order overrides the project pipeline and is inherited by child trials. The driver runs opt once per native object job, including when a single driver invocation compiles several files. A stage's `scope` specifies the LLVM pass manager. A function stage visits eligible functions throughout each selected module.

```json
{"rationale":"Compare scalar cleanup orders in the decoder","request":{"target":{"scope":"file","files":["inflate.c"]},"mode":"automatic","tuner":"grid","reorderStages":false,"stages":[{"scope":"function","passes":["sroa","instcombine","simplifycfg","early-cse"],"reorder":true}]}}
```

For one named function, use `request.mode` set to `patch` and `request.target.scope` set to `function`. Select `file` and `symbol` from the measured project and explain the observation behind the choice in the rationale. Supply an incremental unified diff in `request.diff`. The backend admits content edits only to `llvm/lib/Passes/PassBuilderPipelines.cpp`. Write the file and IR linkage-name guard in the patch and preserve the parent sequence for other functions. The session records this tool as `tune_pass_order` at the tuning level, or the parent level if higher. Each patch measures one candidate with the existing compiler rebuild and project checks. Its target translation unit uses the patched Clang pipeline, replacing any inherited explicit opt order on that file.

The sample saves the pass-manager output for each declared target file under both `control/compile/analysis/unit-*/passes.log` and `candidate/compile/analysis/unit-*/passes.log`. Use the sibling `unit.json` to identify the source. Compare the target's pass sequence and neighboring functions in these traces. The path check constrains the LLVM source edit. The effect on individual functions depends on the patch.

Use manual mode only when measurements or compiler analysis strongly support one exact parameter assignment or pass sequence. Cite that evidence in the request rationale.

Grid search enumerates points in declaration order, with the first dimension varying fastest. Optuna uses its ask/tell interface with TPE and a local study under the trial attempt. It receives the measured candidate/control ratio or a pruned outcome. If TPE suggests a point already evaluated, the study discards the duplicate and enqueues an untried point. Rejected configurations can produce pruned trials. The tuner has no authority to approve a candidate.

Search `compiler_capabilities` by name or help text across all parameter sources in the selected compiler. The optional `scope` filter narrows discovery. Pass the returned keys directly to `tune_parameters`. One search can combine keys from multiple compilation stages, with build-wide or file-specific assignments. The backend routes each key to its compiler entry point.

Native LLVM discovers options from Clang driver, cc1, LLVM and standalone llc help. Frontend options use `-Xclang`, LLVM options use `-mllvm`, and `llc:` keys address the selected llc's complete hidden option catalog. A native object job with llc arguments emits optimized bitcode for llc to compile. Triton applies llc arguments during PTX emission. Rust exposes its integrated LLVM backend through rustc.

For driver and frontend switches, true emits the named switch and false omits it. To explicitly disable a default use the compiler's negative spelling. For value-taking options supply one value per operand, using an array for multiple operands. Exact argument vectors in each available scope support repeated options and spellings absent from help. For example, an automatic dimension `{"name":"driver:argv","values":[[],["-O2"],["-O3","-funroll-loops"]]}` compares three argument vectors. The selected compiler, target and frozen project checks determine which configurations build and pass.

Pass-order tuning uses a separate catalog of production passes. The backend probes default pipeline aliases with the selected opt. When supported, `instcombine<no-verify-fixpoint>` permits a bounded InstCombine run to finish before convergence; IR verification still runs after each pass. The driver emits frontend bitcode, runs the selected pipeline with verification after each pass, then emits native objects using Clang's target options. Pass ordering covers ordinary native object jobs. A legal pass can still expose a compiler bug, and IR verification checks structure rather than program equivalence.

## Policy changes

Use `change_policy` to choose among legal actions. Name the `policy`, declare one or both compiler `regions` from `compiler_capabilities` and explain the invariant the patch preserves. The required `mode` records the intent of the change. Both modes use the same source and measurement path.

* `heuristic` changes features, scores or ranking. For example, adjust the estimated cost of evicting a live interval.
* `decision` selects an action directly. For example, extend an LLVM Advisor to prefer a legal eviction in a specific function. Preserve allocator state and progress guarantees.

The patch can introduce LLVM options. Declare each new option in `parameters` with a numeric or boolean default. The backend builds the patched compiler, checks its hidden help for the declared names and passes the defaults explicitly. Without `search`, the session measures one configuration.

An optional `search` can combine new options with existing ones. See the [policy skill](../../skills/change_policy.md) for an example.

The search uses the same Grid and Optuna rules as parameter tuning. Samples share a compiler build and count as one experiment round. Descendants of the winning sample inherit its patch, parameter values and option catalog. Sibling branches keep their own catalogs.

## Optimization changes

Use `change_optimization` with `region` set to `middle-end` or `back-end`. The chosen region admits changes to implementation, headers, pass registration and accompanying build or TableGen files under its listed roots. This level can add or remove files and change transformations, lowering or emitted code. Cross-region work composes through successive parent candidates.

## Source scope and validation

The backend applies the parent diff and the proposed change in a private Git index against the pinned compiler revision. It checks every added, modified and deleted path against the declared regions. A rejected patch returns an error before the session allocates a trial ID or spends a round.

For a single new file or a single text edit whose old fragments each match the parent exactly once, the backend uses `git apply --recount` to derive hunk lengths from the patch body. It corrects start lines for uniquely matched edits and reports the diff line and file when a fragment is missing from the parent. Multi-file patches use ordinary Git parsing because recounting can treat the next file header as part of the preceding hunk. Builds and replay use the cumulative diff generated by Git from the validated tree.

Both source tools accept an optional project-code target. A file target names measured translation units. A function target names one file and linkage symbol. The patch implements the matching guard. The session checks file membership and records the declared target in the experiment history. Inspect emitted code to verify the reach of the change.

Both source tools measure the cumulative diff using a private compiler build. A tuning trial can inherit a source-modified parent. Its effective level remains the highest level reached in that lineage. A passing result establishes correctness on the frozen project checks. Review of the stated invariant and coverage of affected inputs matter most for changes to compiler implementation. [Compiler builds and measurement](session.md)
