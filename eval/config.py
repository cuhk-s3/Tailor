"""Validated project, command, test and artifact measurement configuration."""

from dataclasses import dataclass
import json
import math
from pathlib import Path
import re


@dataclass(frozen=True)
class Command:
    argv: tuple[str, ...]
    cwd: str
    env: dict[str, str]
    timeout: float
    stdin: str | None


@dataclass(frozen=True)
class Variant:
    name: str
    project: Path
    build: tuple[Command, ...]
    env: dict[str, str]


@dataclass(frozen=True)
class Test:
    name: str
    command: Command


@dataclass(frozen=True)
class Artifact:
    name: str
    artifact: str
    size_tool: str = "llvm-size"
    timeout: float = 300


@dataclass(frozen=True)
class Benchmark:
    name: str
    command: Command
    warmups: int
    repetitions: int


@dataclass(frozen=True)
class Config:
    project: Path
    dataset: Path | None
    baseline: str
    variants: tuple[Variant, ...]
    tests: tuple[Test, ...]
    workloads: tuple[Artifact | Benchmark, ...]
    env: dict[str, str]


def _object(value, allowed, where):
    if not isinstance(value, dict):
        raise ValueError(f"{where} must be an object")
    unknown = value.keys() - allowed
    if unknown:
        raise ValueError(f"unknown keys in {where}: {sorted(unknown)}")
    return value


def _text(value, where):
    if not isinstance(value, str) or not value or "\0" in value:
        raise ValueError(f"{where} must be a nonempty string without NUL bytes")
    return value


def _name(value, where):
    value = _text(value, where)
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", value):
        raise ValueError(f"{where} must start with a letter/digit and use only letters, digits, _, . or -")
    return value


def _timeout(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
        raise ValueError("timeout must be finite and positive")
    return float(value)


def _environment(value):
    if not isinstance(value, dict):
        raise ValueError("env must map names to strings")
    for key, item in value.items():
        _text(key, "environment variable name")
        if "=" in key or not isinstance(item, str) or "\0" in item:
            raise ValueError("invalid environment variable")
    return dict(value)


def _path(value, base, *, directory=False):
    path = (base / _text(value, "path")).resolve()
    if not path.exists() or (directory and not path.is_dir()):
        raise ValueError(f"{'directory' if directory else 'path'} does not exist: {path}")
    return path


def _items(value, where):
    if not isinstance(value, list):
        raise ValueError(f"{where} must be an array")
    return value


def _unique(items, where):
    names = [item.name for item in items]
    if len(names) != len(set(names)):
        raise ValueError(f"duplicate names in {where}")
    return tuple(items)


_COMMAND_KEYS = {"argv", "cwd", "env", "timeout", "stdin"}


def _command(data, timeout):
    _object(data, _COMMAND_KEYS, "command")
    argv = _items(data.get("argv"), "argv")
    if not argv or any(not isinstance(arg, str) or "\0" in arg for arg in argv):
        raise ValueError("argv must be a nonempty array of strings without NUL bytes")
    _text(argv[0], "executable")
    stdin = data.get("stdin")
    if stdin is not None:
        _text(stdin, "stdin path")
    return Command(tuple(argv), _text(data.get("cwd", "{project}"), "cwd"),
                   _environment(data.get("env", {})), _timeout(data.get("timeout", timeout)), stdin)


def _variant(data, base, project, timeout):
    _object(data, {"name", "project", "build", "env"}, "variant")
    source = _path(data["project"], base, directory=True) if "project" in data else project
    commands = tuple(_command(command, timeout) for command in _items(data.get("build", []), "build"))
    return Variant(_name(data.get("name"), "variant name"), source, commands, _environment(data.get("env", {})))


def _test(data, timeout):
    _object(data, _COMMAND_KEYS | {"name"}, "test")
    name = _name(data.get("name"), "test name")
    command = _command({key: value for key, value in data.items() if key in _COMMAND_KEYS}, timeout)
    return Test(name, command)


def _workload(data, timeout):
    if isinstance(data, dict) and data.get("metric") == "runtime":
        _object(data, _COMMAND_KEYS | {"name", "metric", "warmups", "repetitions"}, "runtime workload")
        command = _command({key: value for key, value in data.items() if key in _COMMAND_KEYS}, timeout)
        warmups = data.get("warmups", 1)
        repetitions = data.get("repetitions", 5)
        if type(warmups) is not int or warmups < 0:
            raise ValueError("warmups must be a nonnegative integer")
        if type(repetitions) is not int or repetitions < 1:
            raise ValueError("repetitions must be a positive integer")
        return Benchmark(_name(data.get("name"), "workload name"), command, warmups, repetitions)

    _object(data, {"name", "metric", "artifact", "size_tool", "timeout"}, "artifact workload")
    if data.get("metric", "text_size") != "text_size":
        raise ValueError("metric must be text_size or runtime")
    return Artifact(_name(data.get("name"), "workload name"),
                    _text(data.get("artifact"), "artifact path"),
                    _text(data.get("size_tool", "llvm-size"), "size tool"),
                    _timeout(data.get("timeout", timeout)))


def load_config(path: str | Path) -> Config:
    """Resolve static paths relative to the JSON file, not the invoking directory."""
    path = Path(path).resolve()
    data = json.loads(path.read_text(encoding="utf-8"))
    _object(data, {"project", "dataset", "baseline", "variants", "tests", "workloads",
                   "timeout", "env"}, "configuration")
    project = _path(data.get("project"), path.parent, directory=True)
    dataset = _path(data["dataset"], path.parent) if data.get("dataset") is not None else None
    timeout = _timeout(data.get("timeout", 300))
    variants = _unique([_variant(item, path.parent, project, timeout)
                        for item in _items(data.get("variants"), "variants")], "variants")
    baseline = _name(data.get("baseline"), "baseline")
    if baseline not in {variant.name for variant in variants}:
        raise ValueError("baseline must name a configured variant")
    tests = _unique([_test(item, timeout)
                     for item in _items(data.get("tests", []), "tests")], "tests")
    workloads = _unique([_workload(item, timeout)
                         for item in _items(data.get("workloads", []), "workloads")], "workloads")
    if not tests and not workloads:
        raise ValueError("configure at least one correctness test or workload")
    return Config(project, dataset, baseline, variants, tests, workloads, _environment(data.get("env", {})))
