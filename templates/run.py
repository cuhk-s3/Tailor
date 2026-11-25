#!/usr/bin/env python3
"""Compile a project using the configured LLVM revision, patch and commands."""

import argparse
import json
from pathlib import Path
import re
import subprocess


def run(argv, cwd=None):
    subprocess.run(argv, cwd=cwd, check=True)


def prepare_llvm(config, root, work):
    revision = config["commit"]
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("llvm.commit must be a full Git commit hash")
    patch = (root / config["patch"]).resolve()
    if not patch.read_bytes().strip():
        compiler = (root / config["compiler"]).resolve()
        version = subprocess.check_output([str(compiler), "--version"], text=True)
        if revision not in version:
            raise ValueError("configured compiler does not report llvm.commit")
        return compiler

    from impl.llvm import build_llvm

    result = build_llvm(
        source=root / config["source"], commit=revision, patch=patch,
        output=work / "llvm", cmake_args=config["cmake_args"],
        targets=config.get("targets", ["clang"]), jobs=config["jobs"],
        timeout=config.get("timeout", 3600),
        source_mode=config.get("source_mode", "isolated"),
    )
    if result["status"] != "completed":
        raise RuntimeError(result["error"])
    return Path(result["tools"]["clang"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=Path(__file__).with_name("config.json"))
    parser.add_argument("--work-dir", type=Path, required=True)
    args = parser.parse_args()
    path = args.config.resolve()
    config = json.loads(path.read_text(encoding="utf-8"))
    root = path.parent
    work = args.work_dir.resolve()
    project = (root / config["project"]).resolve()
    if not project.is_dir():
        parser.error(f"project directory does not exist: {project}")
    work.mkdir(parents=True, exist_ok=False)
    compiler = prepare_llvm(config["llvm"], root, work)
    build = work / "build"
    build.mkdir()
    values = {"compiler": str(compiler), "project": str(project),
              "build": str(build), "config_dir": str(root)}
    for command in config["commands"]:
        argv = []
        for argument in command:
            for name, value in values.items():
                argument = argument.replace("{" + name + "}", value)
            argv.append(argument)
        run(argv, cwd=project)


if __name__ == "__main__":
    main()
