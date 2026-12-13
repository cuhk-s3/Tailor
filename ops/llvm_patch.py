"""Build LLVM with agent-authored mid-end or backend transformations."""

from ._base import Op
from ._llvm import Inputs, run

OP = Op(
    description="Build an LLVM source patch that changes what the compiler can generate. "
                "Extend an IR rewrite, add a mid-end pass, or change backend lowering and "
                "instruction selection. The patch can include its analyses and profitability rules.",
    inputs=Inputs,
    handler=run,
)
