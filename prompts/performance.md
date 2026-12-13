# Performance

Generate a project-specific compiler that minimizes the median elapsed time of a representative workload against a fixed Clang `-O3` baseline named `o3`. Use the supplied benchmark and dataset when available. Otherwise select a repeatable project benchmark, document its inputs and expected output, and verify that it exercises the built variant. If the project has no representative workload and none was supplied, request one before searching.

Configure a `runtime` workload with the benchmark command. Keep the machine, inputs, work performed, environment, warmups and repetition count fixed across variants. Check the benchmark output for correctness. Time execution separately from compilation, input preparation and correctness checks. For very short workloads, increase the work per invocation until launch overhead is negligible.

```json
{"name": "benchmark", "metric": "runtime", "argv": ["{build}/benchmark", "{dataset}"], "warmups": 1, "repetitions": 5}
```

Profile the baseline workload to identify hot paths, then inspect their IR and assembly. The evaluator measures wall-clock seconds and retains individual samples. Read the median from `result["workloads"]["benchmark"]["timings"][variant]["seconds"]`. Compare each candidate with the baseline measured in the same evaluation. Recheck marginal gains against run-to-run variation and confirm the selected configuration with fresh measurements.

Record `baseline_seconds` and `candidate_seconds` in each trial. In the confirmed result, report the `runtime` metric, workload name, both medians, `saved_seconds` and the percentage reduction in elapsed time.
