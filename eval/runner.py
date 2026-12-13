"""Execute configured commands and preserve process evidence."""

from contextlib import ExitStack
from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
import signal
import subprocess
from threading import Thread
from time import perf_counter

from .config import Command, Config, Variant


@dataclass(frozen=True)
class Run:
    returncode: int | None
    stdout: Path
    stderr: Path
    timed_out: bool
    error: str | None
    seconds: float | None = None

    @property
    def ok(self):
        return self.returncode == 0 and not self.timed_out and self.error is None


class Runner:
    def __init__(self, config: Config, output: Path):
        self.config = config
        self.output = output
        self.sequence = 0
        (output / "logs").mkdir()

    def _expand(self, text, variant):
        if "{dataset}" in text and self.config.dataset is None:
            raise ValueError("command uses {dataset} but no dataset is configured")
        values = {"project": variant.project, "build": self.output / "build" / variant.name,
                  "dataset": self.config.dataset, "output": self.output, "variant": variant.name}
        for key, value in values.items():
            text = text.replace("{" + key + "}", str(value))
        return text

    def resolve_path(self, path: str, variant: Variant) -> Path:
        return (variant.project / self._expand(path, variant)).resolve()

    def run(self, command: Command, variant: Variant, *, phase: str, label: str) -> Run:
        self.sequence += 1
        prefix = self.output / "logs" / f"{self.sequence:06d}"
        stdout, stderr = prefix.with_suffix(".stdout"), prefix.with_suffix(".stderr")
        argv = [self._expand(arg, variant) for arg in command.argv]
        cwd = self.resolve_path(command.cwd, variant)
        overrides = {key: self._expand(value, variant) for key, value in
                     (self.config.env | variant.env | command.env).items()}
        stdin = self.resolve_path(command.stdin, variant) if command.stdin else None
        seconds = None
        process, error, timed_out = None, None, False
        try:
            with ExitStack() as stack:
                output_stream = stack.enter_context(stdout.open("wb"))
                error_stream = stack.enter_context(stderr.open("wb"))
                input_stream = stack.enter_context(stdin.open("rb")) if stdin else subprocess.DEVNULL
                started = perf_counter()
                process = subprocess.Popen(argv, cwd=cwd, env=os.environ | overrides,
                                           stdin=input_stream, stdout=output_stream, stderr=error_stream,
                                           start_new_session=True)
                try:
                    if phase == "benchmark":
                        # A timed Popen.wait polls with backoff on POSIX, distorting short runs.
                        waiter = Thread(target=process.wait)
                        waiter.start()
                        waiter.join(command.timeout)
                        if waiter.is_alive():
                            raise subprocess.TimeoutExpired(argv, command.timeout)
                        seconds = perf_counter() - started
                    else:
                        process.wait(timeout=command.timeout)
                except subprocess.TimeoutExpired:
                    timed_out = True
                    error = f"command exceeded {command.timeout} seconds"
        except OSError as exception:
            error = str(exception)
        except BaseException as exception:
            error = type(exception).__name__
            raise
        finally:
            if process is not None and (error is not None or process.poll() is None):
                # Kill the process group so timed-out build/test children cannot keep running.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()
            result = Run(process.returncode if process else None, stdout, stderr, timed_out, error, seconds)
            record = {"sequence": self.sequence, "variant": variant.name, "phase": phase,
                      "label": label, "argv": argv, "cwd": str(cwd), "env": overrides,
                      "stdin": str(stdin) if stdin else None, **asdict(result)}
            with (self.output / "commands.jsonl").open("a", encoding="utf-8") as journal:
                journal.write(json.dumps(record, default=str, allow_nan=False) + "\n")
        return result


class EvaluationFailure(RuntimeError):
    """A configured command or correctness check failed."""


def require_success(result: Run, label: str):
    if not result.ok:
        reason = result.error or f"exit code {result.returncode}"
        raise EvaluationFailure(f"{label}: {reason}; see {result.stderr}")
