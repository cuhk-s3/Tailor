"""Build an LLVM patch for cost estimates and TTI behavior."""

from ._base import Op
from ._llvm import Inputs, run

OP = Op(
    description="Build an agent-authored LLVM patch for cost estimates and TTI behavior. "
                "Returns build status, tool paths and evidence; the caller verifies policy "
                "activation and evaluates project correctness and performance.",
    inputs=Inputs,
    handler=run,
)
