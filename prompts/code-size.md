# Code size

Generate a project-specific compiler that minimizes the selected artifact's `.text` bytes against a fixed Clang `-Oz` baseline named `oz`. Select one archive, shared library or executable and record its path. If several independent deliverables are plausible, clarify which one to optimize.

Measure `text_size` after correctness checks. The evaluator sums the `.text` and `.text.*` sections across all archive members using `llvm-size --format=sysv --radix=10`. Keep section naming and packaging consistent. Inspect large objects and functions under `-Oz` to locate opportunities.

```json
{"name": "artifact-size", "metric": "text_size", "artifact": "{build}/libexample.a"}
```

Read the score in bytes from `result["workloads"]["artifact-size"]["artifacts"][variant]["bytes"]`. Record `baseline_bytes` and `candidate_bytes` in each trial. Report `text_size`, `saved_bytes` and the percentage reduction in the confirmed result.
