# Correctness evaluation

After Tailor delivers a candidate, run an independent comparison of the final control and candidate applications. The evaluator reads the bundle and the session work directory. It runs without Pi, leaves the selection and experiment timer unchanged, and writes a separate report.

```sh
npm run evaluate -- outputs/<session-id>
npm run evaluate -- outputs/<session-id> --inputs path/to/test-inputs
```

Keep the final builds under `.runs/<session-id>`. For a custom work directory, pass `--work-dir DIR`. The evaluator locates the validation pair in the analysis index and verifies the measurements, recipe, compiler configuration and patch against the published bundle. A baseline-only delivery has no candidate to compare.

## Binary list

Maintain [evaluation/binaries.json](../../evaluation/binaries.json) or pass a separate file with `--binaries FILE`. Each key is the project directory name. Each command starts with a build-relative executable followed by fixed arguments.

```json
{"zlib": [["minigzip", "-c"], ["test/minigzipstatic", "-c"]]}
```

Use deterministic CPU applications that read stdin and write results to stdout. Both builds must contain each selected executable. Paths absent from both builds are ignored so a list can cover different build layouts. At least one command must match.

## Inputs and results

The default run supplies reproducible byte streams of 1 to 65,536 bytes to applications that accept arbitrary bytes. The commands share a 600-second wall-clock budget. Each receives an equal share of the remaining time when it starts.

With `--inputs DIR`, each command replays the regular files directly in DIR in sorted order. Use valid application examples, including previously collected test inputs. Replay stops after the last file. Incomplete replay is inconclusive.

Each command runs in the project directory with separate sandbox scratch space. The evaluator compares exit status and binary stdout, repeats the first input and confirms differences. A pass requires at least two distinct control outputs. A nonzero control exit, unstable observations, execution errors or exceeding 5 seconds or 16 MiB of stdout per invocation make the comparison inconclusive. Agreement on these inputs cannot detect errors shared by both builds.

The evaluator writes `correctness.json` in a fresh `evaluation-*` directory under the work directory. Use `--output DIR` to name a new directory. Each confirmed difference retains `input.bin`, `control.stdout` and `candidate.stdout` in the numbered command directory. The process exits with 0 for agreement, 1 for a confirmed difference and 2 for an inconclusive result or setup error.
