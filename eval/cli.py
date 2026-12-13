"""Command-line entry point for independent project evaluation."""

import argparse
from pathlib import Path
import sys

from .config import load_config
from .engine import evaluate


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True, help="JSON project, build, test and workload configuration")
    parser.add_argument("--output", type=Path, required=True, help="new directory for build artifacts and results")
    args = parser.parse_args(argv)
    try:
        result = evaluate(load_config(args.config), args.output)
    except KeyboardInterrupt:
        print("Evaluation interrupted", file=sys.stderr)
        return 130
    except (OSError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print(f"{result['status']}: {args.output.resolve() / 'results.json'}")
    if result["status"] != "completed":
        print(result["error"], file=sys.stderr)
        return 1
    for workload, record in result["workloads"].items():
        baseline = result["baseline"]
        unit = record["unit"]
        measurements = record["timings"] if record["metric"] == "runtime" else record["artifacts"]
        print(f"{workload} ({record['metric']}): baseline {baseline} = "
              f"{measurements[baseline][unit]} {unit}")
        for candidate, comparison in record["comparisons"].items():
            value = measurements[candidate][unit]
            print(f"{workload}: {candidate} = {value} {unit}; "
                  f"{candidate} / {result['baseline']} = "
                  f"{comparison['candidate_over_baseline']:.4f} ratio, "
                  f"{comparison['reduction_percent']:.2f}% reduction")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
