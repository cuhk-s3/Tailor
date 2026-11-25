# Autotune

[ops/autotune.py](../../ops/autotune.py) searches an agent-selected parameter space using Optuna. The operation chooses configurations; the supplied evaluator owns compilation, correctness checks and performance measurement.

## Inputs

Call `ops.load("autotune").run(space=space, evaluate=evaluate, trials=40, seed=0)`.

`space` maps parameter names to nonempty lists of distinct candidate values. Each list must use one scalar type: string, integer, float or boolean. Floating values must be finite. The operation does not choose compiler options or infer ranges; the agent can inspect [compiler option discovery](../../utils/options.py) before defining the space.

`evaluate(config)` returns a finite numeric score to minimize, or `None` to reject the configuration. Exceptions stop the search. `trials` is the number of attempts, including rejected and repeated configurations; `seed` controls sampling. This internal trial count is independent of the agent session experiment limit: one evaluated search counts as one experiment, not one experiment per trial. The agent repairs environment or integration failures and resumes or restarts the same logical experiment without spending additional session budget; exceptions still stop the API call.

## Search and results

The operation validates the space and runs Optuna's TPE sampler. Optuna is imported when a search starts, so discovering or loading operations does not require it.

The result contains `best`, `trials` and `seed`. `best` holds the lowest measured score and its configuration, or `None` if every attempt was rejected. Each trial records its configuration, score and `measured` or `rejected` status.

The caller owns logs, baseline selection and independent confirmation. A best observed configuration is not a guarantee of a global optimum.
