"""Session evidence and one scratch directory per logical experiment."""

import fcntl
import json
from pathlib import Path
import shutil


def initialize(work, inputs):
    """Snapshot supplied evidence before the optimization agent starts."""
    work = Path(work)
    work.mkdir(parents=True, exist_ok=False)
    for name in ("baseline", "trials", "validation", "bundle", "shared_context/findings"):
        (work / name).mkdir(parents=True)
    pool = work / "shared_context"
    sources = []
    for number, source in enumerate(inputs, 1):
        target = pool / "inputs" / f"{number:03d}" / source.name
        target.parent.mkdir(parents=True)
        shutil.copyfile(source, target)
        sources.append({"source": str(source), "file": str(target.relative_to(pool))})
    (pool / "inputs.json").write_text(json.dumps(sources, indent=2) + "\n", encoding="utf-8")
    (work / "candidates.json").write_text("[]\n", encoding="utf-8")


def record_candidate(work, candidate):
    """Insert or update by ID and return its stable experiment directory."""
    work = Path(work)
    history = work / "candidates.json"
    candidate_id = candidate["id"]
    if not isinstance(candidate_id, str) or not candidate_id.strip():
        raise ValueError("a candidate needs a nonempty string id")
    trials = work / "trials"
    # The separate lock stays valid when the history file is atomically replaced.
    with (trials / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        records = json.loads(history.read_text(encoding="utf-8"))
        index = next((i for i, row in enumerate(records) if row["id"] == candidate_id), len(records))
        if index == len(records):
            records.append(candidate)
        else:
            records[index] = candidate
        serialized = json.dumps(records, indent=2, allow_nan=False)
        trial = trials / f"{index + 1:03d}"
        trial.mkdir(exist_ok=True)
        pending = trials / ".history.tmp"
        pending.write_text(serialized + "\n", encoding="utf-8")
        pending.replace(history)
    return trial
