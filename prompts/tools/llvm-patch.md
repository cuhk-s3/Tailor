# Patch an LLVM optimization

Trace an observed optimization opportunity to the relevant IR, MIR or target code. Use `llvm_patch` to modify the existing optimization, add a pass or implement a cost model. For a new pass, include its sources, build rules and registration in the patch, and arrange for it to run in the project's compilation pipeline.

Build the patch and an empty-patch control at the same commit with matching settings using the [LLVM build interface](../../docs/implementations/llvm-builds.md). Run the relevant LLVM regression tests. Verify activation on a representative input through optimization remarks, before/after IR or generated assembly.

Evaluate the full project with the returned tools, run its correctness checks and compare the measured objective with the control and fixed baseline. Follow the [shared protocol](../optimize.md) to record the candidate and deliver the accepted patch with its build and activation settings.
