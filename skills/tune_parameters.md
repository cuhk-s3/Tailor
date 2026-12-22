# Tune parameters

Use this method when a compiler mechanism already expresses the desired tradeoff and the workload may favor a different setting. A threshold that works across diverse programs can miss a cluster of profitable calls in a particular project.

## Choose controls and scope

Search `compiler_capabilities` by name or help text across compiler stages. Supply the parent ID to include options introduced on that branch. Inspect the pinned source for units, sentinel values and conditions that make an option effective. Hidden help may omit valid ranges. Choose values for this compiler revision and the decisions observed in the project.

If a useful numeric or boolean constant is hardcoded, use `expose_parameters` when available. Preserve its type, original default, formula, branches and legality checks. Use the returned parent ID for discovery and tuning. Introducing a new feature or changing the formula belongs in `change_policy`.

Use `list_units` to select baseline source files. Top-level `files` shares settings across those files. A dimension's own `files` overrides that selection. Give separate dimensions to files that need independent values. Without either selection, settings apply build-wide.

## Design a search

Start with automatic mode. Include interacting controls and sample both sides of an observed threshold. For example, if ordinary and cold call sites compete for code size, the following request explores both thresholds together.

```json
{"mode":"automatic","tuner":"grid","space":[{"name":"inline-threshold","values":[25,75,150]},{"name":"inline-cold-callsite-threshold","min":0,"max":20,"step":10}]}
```

Integer ranges include reachable endpoints and require a positive step. Use explicit values for floats, switches and irregular choices. Grid runs the full Cartesian product even if a budget is supplied. Use Optuna with a positive trial budget when exhaustive builds are too costly. Its first 10 completed or pruned trials are startup samples. Reserve manual mode for one exact assignment supported by evidence in the rationale.

Check whether the expected decisions actually changed. If a wide range produces identical code, investigate overriding flags, inactive passes or a hard constraint before spending another round on finer steps.
