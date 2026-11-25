"""Measure .text sections after builds and correctness checks."""

import stat

from .config import Command
from .runner import EvaluationFailure, require_success


def _text_size(workload, variant, path, runner):
    command = Command((workload.size_tool, "--format=sysv", "--radix=10", str(path)),
                      "{project}", {"LC_ALL": "C"}, workload.timeout, None)
    run = runner.run(command, variant, phase="measure", label=workload.name)
    require_success(run, f"{variant.name}/{workload.name}/llvm-size")
    sections = []
    in_sections = False
    for line in run.stdout.read_text(encoding="utf-8").splitlines():
        fields = line.split()
        if fields == ["section", "size", "addr"]:
            in_sections = True
            continue
        if not fields or fields[0] == "Total":
            in_sections = False
            continue
        if not in_sections or not (fields[0] == ".text" or fields[0].startswith(".text.")):
            continue
        if len(fields) != 3 or not fields[1].isascii() or not fields[1].isdigit():
            raise EvaluationFailure(f"invalid .text section row: {line!r}; see {run.stdout}")
        sections.append({"name": fields[0], "bytes": int(fields[1])})
    # An absent section or bitcode-only input must not look like a size win.
    size = sum(section["bytes"] for section in sections)
    if size <= 0:
        raise EvaluationFailure(f"no nonempty .text or .text.* sections: {path}; see {run.stdout}")
    return {"bytes": size, "sections": sections, "section_report": str(run.stdout)}


def measure_size(workload, config, runner, results):
    entry = {"metric": "text_size", "unit": "bytes", "artifacts": {}, "comparisons": {}}
    results[workload.name] = entry
    for variant in config.variants:
        path = runner.resolve_path(workload.artifact, variant)
        try:
            info = path.stat()
        except OSError as error:
            raise EvaluationFailure(f"{variant.name}/{workload.name}: cannot read artifact {path}: {error}") from error
        if not stat.S_ISREG(info.st_mode) or info.st_size <= 0:
            raise EvaluationFailure(f"{variant.name}/{workload.name}: artifact must be a nonempty regular file: {path}")
        entry["artifacts"][variant.name] = {"path": str(path), **_text_size(workload, variant, path, runner)}

    baseline = entry["artifacts"][config.baseline]["bytes"]
    for name, artifact in entry["artifacts"].items():
        if name != config.baseline:
            size = artifact["bytes"]
            entry["comparisons"][name] = {
                "candidate_over_baseline": size / baseline,
                "saved_bytes": baseline - size,
                "reduction_percent": 100 * (baseline - size) / baseline,
            }
