"""Build LLVM with new profitability estimates for existing transformations."""

from ._base import Op
from ._llvm import Inputs, run

OP = Op(
    description="Build an LLVM patch that changes how existing legal transformations are priced. "
                "Revise cost features, formulas or TTI cost queries while preserving the available "
                "rewrites, legality checks and code emission.",
    inputs=Inputs,
    handler=run,
)
