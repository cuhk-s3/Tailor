# Independent evaluation

After Tailor delivers a candidate, run an independent comparison of the final control and candidate applications. The evaluator reads the bundle and the session work directory. It runs without Pi, leaves the selection and experiment timer unchanged, and writes a separate report.

```sh
npm run evaluate -- outputs/<session-id>
npm run evaluate -- outputs/<session-id> --inputs path/to/test-inputs
```

Keep the final builds under `.runs/<session-id>`. For a custom work directory, pass `--work-dir DIR`. A baseline-only delivery has no candidate to compare.

## Performance

Run the frozen search benchmark on the delivered performance candidate and its paired control. For [fixed C and C++ workloads](cpp-workloads.md), `--performance` automatically evaluates the complementary cases, checks the recorded suite version and search command, and rejects `--heldout` overrides. Each run writes a fresh `eval-*/performance.json` under the session work directory and prints its path. Use `--output DIR` to select a new directory. The evaluator keeps the selected bundle and `result.json` unchanged even when a repeated measurement shows a slowdown.

```sh
npm run evaluate -- outputs/<session-id> --performance
npm run evaluate -- outputs/<session-id> --performance --heldout /path/to/heldout.json
```

The evaluator checks the selected sample ID and directory against the session index, verifies the delivered configuration, patch and measurements, and times private copies of the retained builds. Bundles with a previous validation pair can also be evaluated. Each workload uses the session's CPU when recorded, one warm-up per variant and five timed executions per variant in alternating order.

`search` records the independent repeat of the frozen command. For agent-defined recipes, to include additional inputs pass a trusted JSON argument array that runs the entire held-out workload once. The command runs from the project directory. For example, a minigzip build can process several files in one invocation.

```json
["sh", "-ec", "exec '{build}/minigzip' -6 -c /data/heldout/a /data/heldout/b > /dev/null"]
```

For fixed workloads or an explicit held-out command the report includes `heldout` and `full`. With an explicit command the caller defines the disjoint sets. Each split records raw timings and arithmetic means in seconds. Full time for each variant is the sum of its two means. Ratio is candidate time divided by control time and speedup is its reciprocal. Completion indicates a successful measurement regardless of speedup.

## Application binding

The [session](session.md) records the application command and paired measurement directory in `result.json`. The evaluator resolves the executable relative to each build, checks the command against the frozen recipe and verifies the measurements, compiler configuration and patch against the delivered bundle.

```json
{"application": {"directory": "trials/001/attempt-abc123/sample-2", "command": ["bin/filter", "-c"]}}
```

If the delivery has no application binding, supply the executable and fixed arguments after `--`. The evaluator uses the session analysis index to locate the selected pair. A command supplied this way cannot override a bound command.

```sh
npm run evaluate -- outputs/<session-id> -- bin/filter -c
```

## Inputs and results

The default run supplies reproducible byte streams of 1 to 65,536 bytes to applications that accept arbitrary bytes. The comparison has a 600-second wall-clock budget.

With `--inputs DIR`, the evaluator replays the regular files directly in DIR in sorted order. Use valid application examples, including previously collected test inputs. Replay stops after the last file. Incomplete replay is inconclusive.

Each application runs in the project directory with separate sandbox scratch space. The evaluator compares exit status and binary stdout, repeats the first input and confirms differences. A pass requires at least two distinct control outputs. A nonzero control exit, unstable observations, execution errors or exceeding 5 seconds or 16 MiB of stdout per invocation make the comparison inconclusive. Agreement on these inputs cannot detect errors shared by both builds.

The evaluator writes `correctness.json` in a fresh `eval-*` directory under the work directory. Use `--output DIR` to name a new directory. Each confirmed difference retains `input.bin`, `control.stdout` and `candidate.stdout` in the numbered command directory. The process exits with 0 for agreement, 1 for a confirmed difference and 2 for an inconclusive result or setup error.
