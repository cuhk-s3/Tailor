"""Ask for an untried point in the declared space, or report its measured outcome."""

import json
import sys

import optuna
from optuna.trial import TrialState


def ask(study, axes):
    space = {axis["name"]: optuna.distributions.IntDistribution(0, axis["size"] - 1)
             for axis in axes}
    seen = {tuple(trial.params[name] for name in space)
            for trial in study.get_trials(deepcopy=False, states=(TrialState.COMPLETE, TrialState.PRUNED))}
    trial = study.ask(space)
    if tuple(trial.params[name] for name in space) in seen:
        # The first len(seen) + 1 mixed-radix points contain at least one unseen point.
        study.tell(trial, state=TrialState.FAIL)
        for ordinal in range(len(seen) + 1):
            point = {}
            for axis in axes:
                ordinal, point[axis["name"]] = divmod(ordinal, axis["size"])
            if tuple(point.values()) not in seen:
                study.enqueue_trial(point)
                break
        trial = study.ask(space)
    return {"number": trial.number, "point": [trial.params[name] for name in space]}


if __name__ == "__main__":
    optuna.logging.set_verbosity(optuna.logging.ERROR)
    study = optuna.create_study(storage="sqlite:///" + sys.argv[1], study_name="customization",
                                direction="minimize", load_if_exists=True)
    request = json.load(sys.stdin)
    if "axes" in request:
        axes = request["axes"]
        if "replace" in request:
            study.tell(request["replace"], state=TrialState.FAIL)
            study.enqueue_trial({axis["name"]: value for axis, value in zip(axes, request["point"])})
        print(json.dumps(ask(study, axes)))
    elif request["score"] is None:
        study.tell(request["number"], state=TrialState.PRUNED)
    else:
        study.tell(request["number"], request["score"])
