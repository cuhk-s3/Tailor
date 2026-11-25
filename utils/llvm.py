"""Build a pinned LLVM patch using an isolated or existing checkout."""

import hashlib
import json
import math
import os
from pathlib import Path
import re
import signal
import subprocess
import time

DEFAULT_CMAKE_ARGS = ["-DCMAKE_BUILD_TYPE=Release", "-DLLVM_ENABLE_PROJECTS=clang",
                      "-DLLVM_ENABLE_ASSERTIONS=ON"]
DEFAULT_TARGETS = ["clang", "opt", "llc", "llvm-objdump", "llvm-size"]


def _validate(source, commit, patch, output, cmake_args, targets, jobs, timeout):
    if not source.is_dir() or not (source / "llvm/CMakeLists.txt").is_file():
        raise ValueError("source must be an LLVM repository with llvm/CMakeLists.txt")
    if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("commit must be a full Git commit hash")
    if not patch.is_file():
        raise ValueError("patch must name a file; an empty patch builds the unmodified control")
    if output == source or source in output.parents:
        raise ValueError("output must be outside the source repository")
    if not isinstance(cmake_args, list) or any(
            not isinstance(arg, str) or not arg.startswith("-D") or "\0" in arg for arg in cmake_args):
        raise ValueError("cmake_args must be a list of CMake -D definitions")
    if not isinstance(targets, list) or not targets or any(t not in DEFAULT_TARGETS for t in targets):
        raise ValueError(f"targets must be a nonempty subset of {DEFAULT_TARGETS}")
    if type(jobs) is not int or jobs < 1:
        raise ValueError("jobs must be a positive integer")
    if type(timeout) not in (int, float) or not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("timeout must be finite and positive")


class _Commands:
    def __init__(self, output, timeout):
        self.output = output
        self.deadline = time.monotonic() + timeout
        self.sequence = 0

    def run(self, argv, cwd):
        self.sequence += 1
        prefix = f"{self.sequence:02d}"
        stdout = self.output / f"{prefix}.stdout"
        stderr = self.output / f"{prefix}.stderr"
        record = {"argv": [str(arg) for arg in argv], "cwd": str(cwd),
                  "stdout": stdout.name, "stderr": stderr.name, "returncode": None}
        process = None
        try:
            remaining = self.deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("LLVM build deadline exceeded")
            with stdout.open("wb") as out, stderr.open("wb") as err:
                # Missing objects should fail locally, not trigger an implicit network fetch.
                process = subprocess.Popen(argv, cwd=cwd, stdout=out, stderr=err,
                                           stdin=subprocess.DEVNULL, start_new_session=True,
                                           env=os.environ | {"GIT_NO_LAZY_FETCH": "1"})
                process.wait(timeout=remaining)
            if process.returncode:
                raise RuntimeError(f"command failed ({process.returncode}); see {stderr}")
        except BaseException as error:
            record["error"] = f"{type(error).__name__}: {error}"
            if process is not None:
                # Build workers must not survive a timeout or interruption of their parent.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()
            raise
        finally:
            if process is not None:
                record["returncode"] = process.returncode
            with (self.output / "commands.jsonl").open("a", encoding="utf-8") as log:
                log.write(json.dumps(record) + "\n")
        return stdout.read_text(encoding="utf-8", errors="replace")


def build_llvm(*, source, commit, patch, output, cmake_args=None, targets=None,
               jobs=2, timeout=3600, source_mode="isolated"):
    """Return build status and tool paths; in_place leaves the patch in source."""
    source, patch, output = (Path(value).resolve() for value in (source, patch, output))
    cmake_args = list(DEFAULT_CMAKE_ARGS) if cmake_args is None else cmake_args
    targets = list(DEFAULT_TARGETS) if targets is None else targets
    _validate(source, commit, patch, output, cmake_args, targets, jobs, timeout)
    if source_mode not in ("isolated", "in_place"):
        raise ValueError("source_mode must be isolated or in_place")
    patch_bytes = patch.read_bytes()
    output.mkdir(parents=True, exist_ok=False)
    saved_patch = output / "llvm.patch"
    saved_patch.write_bytes(patch_bytes)
    checkout = source if source_mode == "in_place" else output / "source"
    build = output / "build"
    result = {"status": "running", "source": str(source), "commit": commit,
              "patch": str(saved_patch), "patch_sha256": hashlib.sha256(patch_bytes).hexdigest(),
              "cmake_args": cmake_args, "targets": targets, "jobs": jobs,
              "timeout": timeout, "source_mode": source_mode,
              "checkout": str(checkout), "build": str(build), "tools": {}}
    commands = _Commands(output, timeout)
    try:
        if source_mode == "isolated":
            commands.run(["git", "clone", "--shared", "--no-checkout", str(source), str(checkout)], output)
            commands.run(["git", "checkout", "--detach", commit], checkout)
        else:
            head = commands.run(["git", "rev-parse", "HEAD"], source).strip()
            if head != commit:
                raise RuntimeError("in_place source HEAD must match commit; prepare the checkout explicitly")
            status = commands.run(["git", "status", "--porcelain", "--untracked-files=all"], source)
            if status.strip():
                raise RuntimeError("in_place source must be clean; preserve existing changes before retrying")
        if patch_bytes.strip():
            commands.run(["git", "apply", "--check", str(saved_patch)], checkout)
            commands.run(["git", "apply", str(saved_patch)], checkout)
        commands.run(["cmake", "-S", str(checkout / "llvm"), "-B", str(build), *cmake_args], output)
        commands.run(["cmake", "--build", str(build), "--target", *targets,
                      "--parallel", str(jobs)], output)
        tools = {name: str(build / "bin" / name) for name in targets}
        if any(not Path(path).is_file() or not os.access(path, os.X_OK) for path in tools.values()):
            raise RuntimeError("LLVM build did not produce all requested executable tools in build/bin")
        result.update(status="completed", tools=tools)
    except Exception as error:
        result.update(status="failed", error=f"{type(error).__name__}: {error}")
    except BaseException as error:
        result.update(status="interrupted", error=type(error).__name__)
        raise
    finally:
        temporary = output / "result.tmp"
        temporary.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        temporary.replace(output / "result.json")
    return result
