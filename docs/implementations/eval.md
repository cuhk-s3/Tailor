# Correctness evaluation

After Tailor delivers a candidate, run an independent comparison of the final control and candidate applications. The evaluator reads the bundle and the session work directory. It runs without Pi, leaves the selection and experiment timer unchanged, and writes a separate report.

```sh
npm run evaluate -- outputs/<session-id>
npm run evaluate -- outputs/<session-id> --inputs path/to/test-inputs
```

Keep the final builds under `.runs/<session-id>`. For a custom work directory, pass `--work-dir DIR`. A baseline-only delivery has no candidate to compare.

## Application binding

The [session](session.md) records the application command and paired validation directory in `result.json`. The evaluator resolves the executable relative to each build, checks the command against the frozen recipe and verifies the measurements, compiler configuration and patch against the delivered bundle.

```json
{"application": {"directory": "validation-abc123", "command": ["bin/filter", "-c"]}}
```

If the delivery has no application binding, supply the executable and fixed arguments after `--`. The evaluator uses the session analysis index to locate the validation pair. A command supplied this way cannot override a bound command.

```sh
npm run evaluate -- outputs/<session-id> -- bin/filter -c
```

## Inputs and results

The default run supplies reproducible byte streams of 1 to 65,536 bytes to applications that accept arbitrary bytes. The comparison has a 600-second wall-clock budget.

With `--inputs DIR`, the evaluator replays the regular files directly in DIR in sorted order. Use valid application examples, including previously collected test inputs. Replay stops after the last file. Incomplete replay is inconclusive.

Each application runs in the project directory with separate sandbox scratch space. The evaluator compares exit status and binary stdout, repeats the first input and confirms differences. A pass requires at least two distinct control outputs. A nonzero control exit, unstable observations, execution errors or exceeding 5 seconds or 16 MiB of stdout per invocation make the comparison inconclusive. Agreement on these inputs cannot detect errors shared by both builds.

The evaluator writes `correctness.json` in a fresh `eval-*` directory under the work directory. Use `--output DIR` to name a new directory. Each confirmed difference retains `input.bin`, `control.stdout` and `candidate.stdout` in the numbered command directory. The process exits with 0 for agreement, 1 for a confirmed difference and 2 for an inconclusive result or setup error.
