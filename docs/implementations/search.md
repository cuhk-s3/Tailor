# Compiler customization

The agent selects the scope of a change independently of how it searches for a candidate. A backend supplies the compiler's parameter domains, pass vocabulary, editable source scopes, build procedure and measurement implementation. Use `compiler_capabilities` to inspect its catalog. LLVM supplies the native C/C++ implementation.

## Tuning

A manual request measures exactly the declared parameter assignment or pass sequence. The agent can inspect the result and issue another manual request. For example, these are tool arguments for one parameter trial and one pass-order trial.

```json
{"rationale":"Reduce expansion at cold calls","request":{"mode":"manual","settings":[{"name":"inline-cold-callsite-threshold","value":5}]}}
```

```json
{"rationale":"Simplify promoted registers before global cleanup","request":{"mode":"manual","order":[{"scope":"function","passes":["sroa","instcombine"]},{"scope":"module","passes":["globaldce"]}]}}
```

For either parameter tuning mode, an optional `files` array applies each assignment to the listed project sources. Select sources from `analysis_context` with `build` set to `baseline`. Use project-relative paths or the catalog's `{project}/` spelling. Omit `files` to tune build-wide settings. For example, this trial varies loop unrolling in the decoder and measures the whole project.

```json
{"rationale":"Measure decoder loop unrolling","files":["inflate.c"],"request":{"mode":"automatic","tuner":"grid","budget":16,"space":[{"name":"unroll-threshold","min":0,"max":300,"step":20}]}}
```

File settings follow the measured parent into child trials and the delivered compiler. For each selected native object job, Clang receives framework defaults, recipe arguments, global tuning arguments and file tuning arguments in that order. A file assignment replaces the global assignment for the same parameter name. Use options that preserve the native compile job. Linking uses the build-wide settings.

```json
{"rationale":"Measure the interaction of two cleanup passes","request":{"mode":"automatic","tuner":"grid","budget":2,"reorderStages":false,"stages":[{"scope":"function","passes":["instcombine","simplifycfg"],"reorder":true}]}}
```

Grid search enumerates points in declaration order, with the first dimension varying fastest. Optuna uses its ask/tell interface with TPE and a local study under the trial attempt. It receives the measured candidate/control ratio or a pruned outcome. Duplicate suggestions reuse the measured outcome. The tuner has no authority to approve a candidate.

The LLVM backend reads the source-built Clang driver's hidden help, cc1 help and LLVM's hidden option help. Search `compiler_capabilities` by `scope` (driver, frontend or llvm) and `query`; use the returned name in manual settings or automatic dimensions. Driver and frontend keys include their full help spelling, such as `driver:-fvectorize` and `frontend:-D <macro>=<value>`. LLVM options use names such as `unroll-threshold`. The framework forwards frontend arguments through -Xclang and LLVM arguments through -mllvm.

For driver and frontend switches, true emits the named switch and false omits it. To explicitly disable a default use the compiler's negative spelling. For value-taking options supply one value per operand, using an array for multiple operands. Exact argument vectors in `driver:argv`, `frontend:argv` or `llvm:argv` support repeated options and spellings absent from help. For example, an automatic dimension `{"name":"driver:argv","values":[[],["-O2"],["-O3","-funroll-loops"]]}` compares three argument vectors. The selected compiler, target and frozen project checks determine which configurations build and pass.

Pass-order tuning uses a separate catalog of production passes. The driver emits frontend bitcode, runs the selected pipeline with verification after each pass, then emits native objects using Clang's target options. Pass ordering covers ordinary native object jobs. A legal pass can still expose a compiler bug, and IR verification checks structure rather than program equivalence.

## Heuristic changes

Use `change_heuristic` to revise how existing legal alternatives are ranked. The LLVM scopes cover inlining, live-interval priority, eviction and target cost estimates. For example, the `eviction` scope admits modifications to the existing RegAllocEvictionAdvisor.cpp. The request names the heuristic, describes the invariant it relies on and supplies an incremental source diff.

The backend applies the parent diff and then the proposed change in a private Git index against the compiler's pinned revision. When Git rejects a text edit to one existing file, the backend can correct hunk coordinates and counts if each old fragment matches the parent exactly once. If the edit still fails, the agent receives the Git error and can inspect the source and resubmit before the session allocates a trial ID or spends a round. The backend checks every added, modified and deleted path against the actual parent tree. Heuristic changes admit content edits to existing allowlisted regular files only. File-level scope constrains where the implementation can change. The agent and reviewer must still check that the edited decision preserves legality.

## Optimization changes

Use `change_optimization` with `region` set to `middle-end` or `back-end`. The chosen region admits changes to implementation, headers, pass registration and accompanying build or TableGen files under its listed roots. This level can add or remove files and change transformations, lowering or emitted code. Cross-region work composes through successive parent candidates.

Both source tools measure the cumulative diff using a private compiler build. A tuning trial can inherit a source-modified parent. Its effective level remains the highest level reached in that lineage. A passing result establishes correctness on the frozen project checks. Review of the stated invariant and coverage of affected inputs matter most for changes to compiler implementation. [Compiler builds and measurement](session.md)
