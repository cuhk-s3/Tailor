"""Shared inputs and execution for LLVM source-patch operations."""

from dataclasses import dataclass, field
from pathlib import Path

from utils.llvm import DEFAULT_CMAKE_ARGS, DEFAULT_TARGETS, build_llvm


@dataclass
class Inputs:
    source: str | Path = field(metadata={"description": "Local LLVM repository containing the base commit and required objects."})
    commit: str = field(metadata={"description": "Full LLVM base commit, matched to the analyzed compiler."})
    patch: str | Path = field(metadata={"description": "Agent-authored Git patch; empty for an unmodified control build."})
    output: str | Path = field(metadata={"description": "New scratch directory for build, logs, patch snapshot and result."})
    cmake_args: list = field(default_factory=lambda: list(DEFAULT_CMAKE_ARGS), metadata={"description": "Complete CMake -D settings; include projects, target backends, build type and assertions."})
    targets: list = field(default_factory=lambda: list(DEFAULT_TARGETS), metadata={"description": "LLVM tools to build: clang, opt, llc, llvm-objdump and/or llvm-size."})
    source_mode: str = field(default="isolated", metadata={"description": "isolated clones source; in_place patches a clean existing checkout at commit and leaves it patched. Caller manages exclusive access and restoration."})
    jobs: int = field(default=2, metadata={"description": "Maximum parallel LLVM build jobs."})
    timeout: float = field(default=3600, metadata={"description": "Total checkout, patch and build deadline in seconds."})


def run(inputs):
    return build_llvm(**vars(inputs))
