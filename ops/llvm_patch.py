"""Build LLVM with a custom optimization patch."""

from ._base import Op
from ._llvm import Inputs, run

OP = Op(
    description="Apply a Git patch to a pinned LLVM checkout and build the requested tools. "
                "Use for changes to existing optimizations, new passes or custom cost models.",
    inputs=Inputs,
    handler=run,
)
