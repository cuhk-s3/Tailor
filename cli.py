import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import subprocess
import sys

from utils.session import initialize

ROOT = Path(__file__).resolve().parent
PROMPTS = ROOT / "prompts"
OUTPUT_SCHEMA = ROOT / "templates" / "delivery.json"
OBJECTIVE_METRICS = {"code-size": "text_size", "performance": "runtime"}
TOOL_GUIDES = {
    "autotune": "autotune.md",
    "inlining": "advisor.md",
    "regalloc": "advisor.md",
    "eviction": "advisor.md",
    "cost_model": "cost-model.md",
    "llvm_patch": "llvm-patch.md",
}


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("-C", "--project", type=Path, default=Path.cwd(),
                        help="project working directory (default: current directory)")
    parser.add_argument("--objective", choices=OBJECTIVE_METRICS, default="code-size",
                        help="optimization objective (default: code-size)")
    parser.add_argument("--output", type=Path,
                        help="new compiler bundle directory (default: outputs/session-TIMESTAMP)")
    parser.add_argument("--work-dir", type=Path,
                        help="new scratch directory (default: .runs/session-TIMESTAMP)")
    parser.add_argument("--shared-context", type=Path, action="append", default=[], metavar="FILE",
                        help="snapshot a pre-collected evidence file in the session (repeatable)")
    parser.add_argument("--tools", nargs="+", action="extend", choices=TOOL_GUIDES,
                        help="enabled compiler operations (default: all)")
    parser.add_argument("-n", "--max-experiments", type=int, default=5,
                        help="maximum evaluated experiments; environment retries and autotune trials are excluded (default: 5)")
    parser.add_argument("--no-tui", action="store_true",
                        help="use codex exec even in an interactive terminal")
    parser.add_argument("--codex", default="codex", help="Codex executable")
    parser.add_argument("-m", "--model", help="override the configured Codex model")
    parser.add_argument("-p", "--model-provider", help="override the configured Codex model provider")
    parser.add_argument("--sandbox", choices=("read-only", "workspace-write", "danger-full-access"),
                        help="override the configured Codex sandbox")
    args = parser.parse_args(argv)
    if args.max_experiments < 1:
        parser.error("--max-experiments must be a positive integer")
    return args


def session_prompt(project, output, work_dir, names, max_experiments, objective="code-size"):
    enabled = list(dict.fromkeys(TOOL_GUIDES if names is None else names))
    if not enabled:
        raise ValueError("at least one compiler tool must be enabled")
    unknown = set(enabled) - TOOL_GUIDES.keys()
    if unknown:
        raise ValueError(f"unknown compiler tools: {', '.join(sorted(unknown))}")
    guides = list(dict.fromkeys(PROMPTS / "tools" / TOOL_GUIDES[name] for name in enabled))
    protocol = PROMPTS / "optimize.md"
    objective_guide = PROMPTS / f"{objective}.md"
    for path in [objective_guide, protocol, *guides, PROMPTS / "common-errors.md", OUTPUT_SCHEMA]:
        if not path.is_file():
            raise ValueError(f"missing task instructions: {path}")
    selected = "\n".join(f"* {path}" for path in guides)
    return f"""Generate a project-specific compiler for the {objective} objective.

Project: {project}
CompilerAgent toolkit: {ROOT}
Final compiler bundle: {output}
Scratch work directory: {work_dir}
Shared context pool: {work_dir / 'shared_context'}
Trial directories: {work_dir / 'trials'} (use utils.session.record_candidate)
Staged compiler bundle: {work_dir / 'bundle'}
Final response schema: {OUTPUT_SCHEMA}
Session experiment limit: {max_experiments}
Enabled tools: {', '.join(enabled)}

Read the selected objective at {objective_guide} and the shared task protocol at {protocol}.
Then read these tool guides, using only sections for enabled operations:
{selected}

The enabled tools restrict optimization mechanisms, including implementations
outside ops. Follow the protocol's selection and combination rules. Shared
analysis, evaluation, environment repair and delivery remain available.
Cross-references to disabled tools do not authorize their use or require trials.
Resolve relative links from the containing document. Read files at their exact
paths.
Prepare and test the bundle in the staged directory. Keep experiment records
in scratch. The launcher publishes the config, candidates and staged runtime
files from the completed delivery. Do not write directly to output.
"""


def run(args):
    project = args.project.resolve()
    if not project.is_dir():
        raise ValueError(f"project directory does not exist: {project}")
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    output = (args.output or ROOT / "outputs" / f"session-{timestamp}").resolve()
    work_dir = (args.work_dir or ROOT / ".runs" / f"session-{timestamp}").resolve()
    if output == work_dir or output in work_dir.parents or work_dir in output.parents:
        raise ValueError("output and work directories must be separate, non-nested paths")
    if output.exists() or work_dir.exists():
        raise ValueError("output and work directories must both be new")
    prompt = session_prompt(project, output, work_dir, args.tools, args.max_experiments, args.objective)
    inputs = [path.resolve() for path in args.shared_context]
    for path in inputs:
        if not path.is_file():
            raise ValueError(f"shared context input must be a file: {path}")
    initialize(work_dir, inputs)
    output.mkdir(parents=True, exist_ok=False)
    return launch_codex(
        project=project, output=output, work_dir=work_dir, prompt=prompt,
        codex=args.codex, model=args.model, model_provider=args.model_provider,
        sandbox=args.sandbox, objective=args.objective,
        interactive=not args.no_tui and sys.stdin.isatty() and sys.stdout.isatty(),
    )


def launch_codex(*, project, output, work_dir, prompt, codex="codex", model=None,
                 model_provider=None, sandbox=None, interactive=False, objective="code-size"):
    response_path = work_dir / "delivery.json"
    command = [codex] if interactive else [codex, "exec"]
    command += ["--cd", str(project), "--add-dir", str(output), "--add-dir", str(work_dir)]
    if model:
        command += ["--model", model]
    if model_provider:
        command += ["--config", f"model_provider={json.dumps(model_provider)}"]
    if sandbox:
        command += ["--sandbox", sandbox]
    if interactive:
        prompt += (f"\nIn this terminal session, write the final JSON to {response_path} "
                   "after validation. Then tell the user to exit Codex with /quit "
                   "so the launcher can publish the result.\n")
    else:
        prompt += "\nReturn the delivery as your final schema-constrained JSON response.\n"
    (work_dir / "prompt.md").write_text(prompt + "\n", encoding="utf-8")
    print(f"Compiler bundle: {output}\nSession work: {work_dir}", file=sys.stderr, flush=True)
    validator = None
    if interactive:
        from jsonschema import Draft202012Validator

        validator = Draft202012Validator(json.loads(OUTPUT_SCHEMA.read_text(encoding="utf-8")))
        result = subprocess.run([*command, prompt], check=False)
    else:
        command += ["--skip-git-repo-check", "--color", "never", "--output-schema",
                    str(OUTPUT_SCHEMA), "--output-last-message", str(response_path), "-"]
        with (work_dir / "stderr.log").open("w") as errors:
            result = subprocess.run(command, input=prompt + "\n", text=True,
                                    encoding="utf-8", stderr=errors, check=False)
    if result.returncode:
        print(f"Codex exited {result.returncode}. Session work: {work_dir}", file=sys.stderr)
        return result.returncode if result.returncode >= 0 else 128 - result.returncode
    if not response_path.is_file():
        raise ValueError(f"Codex exited without a final delivery. Session work: {work_dir}")
    return publish_delivery(response_path, work_dir / "bundle", output, validator=validator, objective=objective)


def publish_delivery(response_path, bundle, output, *, validator=None, objective="code-size"):
    response = json.loads(response_path.read_text(encoding="utf-8"))
    if validator is not None:
        error = next(validator.iter_errors(response), None)
        if error:
            raise ValueError(f"Invalid delivery in {response_path}: {error.message}")
    if response.get("status") != "completed":
        print(f"Delivery incomplete: {response.get('reason')}; see {response_path}",
              file=sys.stderr)
        return 1
    config, candidates = response.get("config"), response.get("candidates")
    if config is None or candidates is None:
        raise ValueError(f"completed response is missing config or candidates: {response_path}")
    metric = OBJECTIVE_METRICS[objective]
    if config.get("best_result", {}).get("metric") != metric:
        raise ValueError(f"delivery metric must be {metric} for {objective}")
    unit = "seconds" if objective == "performance" else "bytes"
    if any(f"candidate_{unit}" not in row["result"] for row in candidates):
        raise ValueError(f"candidate measurements must use {unit} for {objective}")
    for name in ("run.py", "llvm.patch"):
        shutil.copy2(bundle / name, output / name)
    if (bundle / "impl").exists():
        shutil.copytree(bundle / "impl", output / "impl",
                        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    for name, value in (("config.json", config), ("candidates.json", candidates)):
        (output / name).write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
    print(f"Compiler bundle written: {output}", file=sys.stderr)
    return 0


def main(argv=None):
    args = parse_args(argv)
    try:
        return run(args)
    except KeyboardInterrupt:
        print("Codex session interrupted", file=sys.stderr)
        return 130
    except (ImportError, OSError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
