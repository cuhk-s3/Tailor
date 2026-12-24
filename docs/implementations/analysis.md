# Cross-stage analysis

A compiler customization trial can use the outcome of an earlier compilation to change a decision that precedes it. For example, an agent can ask whether a vectorizer's interleave choice increased register pressure. The first compilation provides evidence about generated code. The proposed heuristic must use features that exist when the vectorizer runs. A subsequent compilation tests the prediction against its paired control.

The design borrows two mechanisms from production compilers. LLVM optimization remarks attach a pass, decision, function and optional location to structured arguments. The llvm-remarkutil instruction-mix and size-diff commands use such records to compare generated code. Profile-guided optimization carries observations from an earlier run into a later compilation. Tailor uses this cross-run pattern for experiment selection. It does not install an instrumentation profile or inject observations into a running pass. [LLVM remarks](https://llvm.org/docs/Remarks.html) · [Clang profile-guided optimization](https://clang.llvm.org/docs/UsersManual.html#profile-guided-optimization)

## Capture and identity

A backend provides unit discovery, function reports and optional external file import. The session registers successful measurements, including every measured tuner sample, its paired control and the code-size validation build. For instance, 001.2 identifies the second sampled configuration in trial 001, and 001.2.control identifies the control built for that sample.

For ordinary native LLVM object jobs the driver captures optimization remarks from the actual compilation and retains the object before linking. An explicit opt pipeline records middle-end remarks separately and retains the optimized bitcode passed to code generation. The default Clang pipeline emits one combined record stream. The unit manifest identifies the source, target, CPU, target features, pipeline and compiler job. Retaining records and objects increases scratch space and build time. Device jobs and LTO do not provide the same capture coverage.

Automatic comparison requires one unit on each side with the same normalized source path, source digest, target triple, CPU and ordered target features. Source digests cover the primary input up to 64 MiB. Header contents are not part of this identity. Functions join by exact linkage name inside the matched unit. Ambiguous units remain separate. An inlined or removed function can appear on only one side. A missing spill count is unknown. Program time and executable size belong to the whole build.

## Build profiles

After the initial baseline measurement, LLVM collects an objective-specific profile in a separate diagnostic step. For performance on Linux, perf records user-space CPU-clock samples at a requested 997 Hz over one execution of the frozen benchmark and its descendants. The benchmark uses a private copy of the measured build. Sampling requires an executable perf on PATH or at `.deps/perf/bin/perf` with permission to record the event. Counts include sampled libraries and unresolved addresses. Their denominator is the total recorded samples, and short workloads can yield few samples.

For code size, llvm-nm reads sized text symbols and weak definitions in the measured artifact, retaining archive member names. Stripped files and formats without symbol sizes may yield no rows. Symbol sizes can overlap at aliases or omit unattributed bytes. The objective still measures text sections. Either collector records an issue when unavailable and exploration can continue.

The baseline tool returns profile IDs. During exploration, call `collect_profile` with an exact measured build ID from `analysis_overview`. Each call uses the retained artifact and frozen recipe and returns a fresh evidence ID, including for repeated observations of the same build. Collect the paired control by its own build ID. Collection consumes no experiment rounds. `analysis_overview` lists their metric, source command or artifact, coverage and any issue. Select a profile ID to page through descending symbol weights or filter by exact symbol. Profiles can be cited as experiment evidence. Full profiles stay in the session work directory as `*.profile.json` files with their measured build IDs. The delivered `evidence.json` indexes these profiles by build and evidence ID.

Supply an external profile with `--shared-context FILE.profile.json`. Its input ID and original path identify the snapshot independently of the measured baseline. The JSON fields are `metric` (either `cpu-samples` or `text-symbol-bytes`), `source` (benchmark argv or a one-element artifact path array) and `rows`. Each row has an `image`, a `symbol` and a positive integer `value` in samples or bytes. A profile with no observations carries an empty row array and an `issue` string.

## Query and feedback

Use `rank_functions` to discover project linkage names and their captured translation units. It defaults to the baseline and the latest profile collected for that build. Select a build, profile, project file or exact symbol to narrow the query. Results rank individual image observations by CPU samples or text-symbol bytes, then list captured functions without a matching weight alphabetically. Sample totals cover the entire profile. Matching units share the exact remark name; multiple matches remain visible even under a file filter. Check the image and unit evidence before attributing a weight. Explicitly selected external profiles retain their imported provenance.

`run_status` returns the count and five most recent IDs for each evidence category. Use `analysis_overview` for the catalog of inputs, measured builds, profiles, reports and diagnostics. Use `list_units` with a build ID to list translation units, `read_profile` with a profile ID to page through weights and `lookup_symbol` with an exact linkage name to search across builds and inputs. Omit unused filters. A star does not select all files or symbols.

## Joint analysis

Call `analyze_unit` with a build and unit to collect a report. Use `read_analysis` with its ID to revisit it. Selecting an exact symbol in a measured report returns a `joint` view. Its reference defaults to the paired control. Call `compare_analysis` with distinct measured report IDs in `current` and `reference` and the exact `symbol` to compare the same function across builds. The unit identity must match uniquely on both sides. The top-level `comparison` and `changes` always describe the paired control.

For example, to investigate a change in loop expansion, supply the two report IDs returned for the function.

```json
{"current":"report-current","symbol":"scan","reference":"report-earlier","query":"unroll"}
```

The free-text query searches remark fields and arguments across both builds. A hit brings in other remarks at the same exact debug location. The tool also searches the compiler catalog for parameters and passes using the same text. These matches suggest possible controls. Check the compiler source to determine which decisions they affect.

Use `location` to narrow the remarks to a recorded file, line and column. Each row identifies the stage and counts identical records on each side. Changed locations appear first. Use `offset` to page through the results. Remarks without a location can match a query directly. A common source position can cover several operations, including inlined copies. It cannot establish which IR value became a particular machine instruction.

The function metrics and their differences retain function scope under a location filter. Missing records stay unknown. Profile matches retain their image and sample denominator because the same symbol can appear in multiple images. Whole-build measurements and the function observations have distinct scopes.

Use `analysis_detail` to examine IR, disassembly, symbols, target instruction costs or greedy allocation MIR. Each successful diagnostic gets a citable ID and records the report, tool, path and input origin. The joint view includes related diagnostics. Object disassembly and custom-pipeline bitcode use retained artifacts. Other IR views may require diagnostic replay. MIR and cost probes use the llc and opt from the selected compiler build. Account for replay and diagnostic options when explaining a measured outcome.

## Compare optimized LLVM IR

For native C and C++ builds, call `ir_diff` with two distinct measured build IDs and a project-relative file. Each build must contain exactly one unit for that file and the primary source digests must match. The builds may use different CPU settings or pipelines. The tool runs on demand, requires the host `diff` command and consumes no experiment round.

```json
{"reference":"014.3","current":"019.1","file":"deflate.c","symbol":"longest_match"}
```

The unified diff runs from `reference` to `current`. Omit `symbol` to compare the modules, ignoring the temporary ModuleID comment. An exact IR linkage name selects the printed function definition. A definition present on one side appears as an addition or deletion. If neither side defines the function, the tool reports an error. SSA numbering and metadata references can change without a semantic change. Function comparisons exclude definitions of attributes and metadata outside the function.

The tool reuses saved IR diagnostics or obtains IR from retained bitcode or diagnostic replay. Replay checks the primary source digest and depends on the original headers and build environment. The result includes a citable ID, the full module paths `referenceIR` and `currentIR`, and a preview. Use `inspect` in the evidence area with the returned `path` to read the complete `ir.diff`. An empty diff produces the preview `No IR changes.` The two comparison inputs are saved beside the diff as `reference.ll` and `current.ll`.

## Local equivalence with Alive2

Native LLVM sessions offer `verify_ir` as an optional diagnostic. Install Alive2's `alive-tv` at `.deps/alive2/bin/alive-tv` or on `PATH`. Only this tool requires Alive2. A call consumes no experiment round and has no effect on acceptance.

Pass the ID of a function-scoped `ir_diff`, the reference and current SSA results, and a one-to-one list of input pairs. For example, the following call compares a condition computed with 16-bit operations against a version using zero extensions and 32-bit operations.

```json
{"diff":"diff-example","source":"%61","target":"%65","inputs":[{"source":"%44","target":"%44"},{"source":"%56","target":"%56"},{"source":"%39","target":"%39"},{"source":"%57","target":"%57"}]}
```

The tool walks operand definitions backward in a single block on each side. It accepts up to 64 instructions per side and 64 input pairs. Supported instructions use scalar integers of 1 to 64 bits, unquoted SSA names, arithmetic (`add`, `sub`, `mul`), bitwise operations, shifts, `icmp`, `trunc`, `sext` and `zext`. Flags are preserved. Unsupported instructions and metadata inside the expression, missing definitions, unused inputs and mismatched types raise an error before verification.

Each pair becomes a shared argument starting at `%in0`. The mapping is an assumption. The extracted functions omit path conditions, memory operations and surrounding code. Alive2 checks both directions with its default poison and undef semantics, a 5-second SMT timeout and a 15-second process limit.

The diagnostic ID records the diff, roots, mapping and status. Inspect `pair` for the generated `pair.ll` and `path` for `alive-tv.log`. Only explicit bidirectional success yields `verified`. A `counterexample` shows a failure in at least one direction for the extracted expressions. Check the input's reachability in the original function. A `timeout` or `unknown` leaves equivalence unresolved.

## Shared knowledge

The agent maintains `shared-context.md` as free-form Markdown. It can explain what the code computes, connect a middle-end decision to machine behavior, and revise the interpretation when a counterexample appears. The session starts with an empty file and copies it unchanged at delivery. Trial history, profile rankings and validation output stay in their own records.

Read the file with `inspect` in the evidence area. `write_shared_context` writes `notes` as the complete document. `edit_shared_context` replaces one exact passage specified by `before` with `after`. A missing or ambiguous passage leaves the file unchanged. Cite a registered input, report, profile or diagnostic with `[[evidence:ID]]`. The session checks explicit citations before writing. The interpretation of the evidence remains the agent's responsibility.

The delivered `evidence.json` indexes the original session work directory. Keep that directory to inspect the underlying artifacts. `candidates.json` retains citations, predictions and measured feedback. The CLI records Pi messages and tool calls in the work directory under `trajectory/`. Passing a Markdown file to another run with `--shared-context` imports a snapshot with its own identity. IDs in its text are local to the originating session.

Each shared-context input has a session-local ID, original path and distinct snapshot path. LLVM .opt.yaml and .opt.yml files are indexed by function. Clang .s listings with function boundary comments contribute mnemonic counts and assembly instruction lines. Other inputs remain available as raw snapshots. An external file with a matching symbol is a related source with unverified build identity.

An experiment can cite registered evidence IDs. For cross-stage feedback it can also supply a report ID, exact symbol, available upstream feature and predicted downstream change. The session checks the citation and records the prediction with the proposal. For each measured sample it looks for the same unit and function, attaches a new report and returns the observed metrics in feedbackResults. A missing or ambiguous match is recorded explicitly. The test suite and measured objective determine acceptance. The session work directory retains the analysis index, reports, evidence citations, feedback, raw compiler artifacts and imported snapshots.
