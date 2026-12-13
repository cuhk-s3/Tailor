"""Build and test configured variants before measuring the configured workloads."""

from dataclasses import asdict
import json
from pathlib import Path
from statistics import median

from .config import Benchmark, Config
from .size import measure_size
from .runner import EvaluationFailure, Runner, require_success


def _write(path, value):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, indent=2, default=str, allow_nan=False) + "\n", encoding="utf-8")
    temporary.replace(path)


def _prepare(config, runner, results):
    for variant in config.variants:
        build = runner.output / "build" / variant.name
        build.mkdir(parents=True)
        entry = {"project": str(variant.project), "build": str(build), "tests": {}, "status": "building"}
        results[variant.name] = entry
        for index, command in enumerate(variant.build):
            run = runner.run(command, variant, phase="build", label=str(index))
            require_success(run, f"{variant.name}/build/{index}")
        entry["status"] = "testing"
        for test in config.tests:
            run = runner.run(test.command, variant, phase="test", label=test.name)
            entry["tests"][test.name] = "passed" if run.ok else "failed"
            require_success(run, f"{variant.name}/test/{test.name}")
        entry["test_status"] = "passed" if config.tests else "not_configured"
        entry["status"] = "ready"


def _measure_runtime(workload, config, runner, results):
    timings = {variant.name: {"samples": []} for variant in config.variants}
    entry = {"metric": "runtime", "unit": "seconds", "timings": timings, "comparisons": {}}
    results[workload.name] = entry
    for index in range(workload.warmups + workload.repetitions):
        # Rotate the starting variant to distribute order effects across samples.
        offset = index % len(config.variants)
        for variant in config.variants[offset:] + config.variants[:offset]:
            run = runner.run(workload.command, variant, phase="benchmark", label=workload.name)
            require_success(run, f"{variant.name}/{workload.name}")
            if index >= workload.warmups:
                timings[variant.name]["samples"].append(run.seconds)
    for timing in timings.values():
        timing["seconds"] = median(timing["samples"])
    baseline = timings[config.baseline]["seconds"]
    for name, timing in timings.items():
        if name != config.baseline:
            seconds = timing["seconds"]
            entry["comparisons"][name] = {
                "candidate_over_baseline": seconds / baseline,
                "saved_seconds": baseline - seconds,
                "reduction_percent": 100 * (baseline - seconds) / baseline,
            }


def evaluate(config: Config, output: str | Path) -> dict:
    """Return results, including failures; reject an existing output directory."""
    output = Path(output).resolve()
    output.mkdir(parents=True, exist_ok=False)
    _write(output / "config.json", asdict(config))
    result = {"status": "running", "baseline": config.baseline,
              "variants": {}, "workloads": {}}
    try:
        runner = Runner(config, output)
        _prepare(config, runner, result["variants"])
        for workload in config.workloads:
            measure = _measure_runtime if isinstance(workload, Benchmark) else measure_size
            measure(workload, config, runner, result["workloads"])
        result["status"] = "completed"
    except EvaluationFailure as error:
        result.update(status="failed", error=str(error))
    except BaseException as error:
        result.update(status="interrupted" if isinstance(error, KeyboardInterrupt) else "failed",
                      error=f"{type(error).__name__}: {error}")
        raise
    finally:
        for variant in result["variants"].values():
            if variant["status"] in ("building", "testing"):
                variant["status"] = "failed"
        _write(output / "results.json", result)
    return result
