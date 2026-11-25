import math
from dataclasses import dataclass, field
from typing import Callable

from ._base import Op


@dataclass
class Inputs:
    space: dict = field(metadata={"description": "Agent-selected parameter names and candidate values."})
    evaluate: Callable = field(metadata={"description": "Build/check/measure a config; return a score or None to reject."})
    trials: int = field(default=40, metadata={"description": "Internal search attempts, including rejected and repeated settings; independent of the session experiment limit."})
    seed: int = field(default=0, metadata={"description": "Sampler random seed."})


def _validate_space(space):
    if not isinstance(space, dict) or not space:
        raise ValueError("space must be a nonempty mapping of names to choices")
    result = {}
    for name, choices in space.items():
        if not isinstance(name, str) or not name or not isinstance(choices, list) or not choices:
            raise ValueError("each parameter requires a nonempty name and choice list")
        kind = type(choices[0])
        if kind not in (str, int, float, bool) or any(type(value) is not kind for value in choices):
            # Optuna categorical equality can merge True, 1 and 1.0.
            raise ValueError(f"{name}: choices must have one scalar type")
        if kind is float and any(not math.isfinite(value) for value in choices):
            raise ValueError(f"{name}: choices must be finite")
        if len(set(choices)) != len(choices):
            raise ValueError(f"{name}: choices must be distinct")
        result[name] = list(choices)
    return result


def _run(inputs):
    """Minimize evaluate(config) over categorical choices.

    evaluate returns a finite scalar score, or None to reject a candidate.
    Exceptions stop the search. Builds, correctness checks, measurement logs and
    independent confirmation belong to the caller. Repeated settings are allowed.
    """
    space = _validate_space(inputs.space)
    evaluate, trials, seed = inputs.evaluate, inputs.trials, inputs.seed
    if not callable(evaluate):
        raise TypeError("evaluate must be callable")
    if type(trials) is not int or trials < 1:
        raise ValueError("trials must be a positive integer")
    if type(seed) is not int or not 0 <= seed < 2**32:
        raise ValueError("seed must be an integer in [0, 2**32)")

    # Listing or loading operations must not require the tuning dependency.
    import optuna

    study = optuna.create_study(direction="minimize", sampler=optuna.samplers.TPESampler(seed=seed))

    def objective(trial):
        config = {name: trial.suggest_categorical(name, choices) for name, choices in space.items()}
        value = evaluate(config)
        if value is None:
            raise optuna.TrialPruned("candidate rejected by evaluator")
        if type(value) not in (int, float) or not math.isfinite(value):
            raise ValueError("evaluate must return a finite scalar score or None")
        return float(value)

    study.optimize(objective, n_trials=trials)
    records = [{"config": trial.params, "score": trial.value,
                "status": "rejected" if trial.state == optuna.trial.TrialState.PRUNED else "measured"}
               for trial in study.trials]
    measured = [record for record in records if record["status"] == "measured"]
    best = min(measured, key=lambda record: record["score"]) if measured else None
    return {"best": None if best is None else {"config": dict(best["config"]), "score": best["score"]},
            "trials": records, "seed": seed}


OP = Op(
    description="Input: selected search space, evaluator and budget. Process: minimize the evaluator's score with Optuna. Result: best configuration and trial records.",
    inputs=Inputs,
    handler=_run,
)
