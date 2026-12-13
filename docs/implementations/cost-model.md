# LLVM cost-model builds

The `cost_model` operation builds patches to the profitability estimates of existing legal transformations, including cost queries in TargetTransformInfo (TTI). The transformation's candidate patterns, legality checks and code emission stay fixed. The [tool guide](../../prompts/tools/cost-model.md) defines model investigation and design. Inputs, build results, failures and delivery follow the [shared LLVM build contract](llvm-builds.md).

The operation constructs the compiler; the agent analyzes assembly, authors the patch and validates the resulting project. A successful build does not establish correctness or improved performance.
