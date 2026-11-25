# Inlining

`ops.load("inlining")` builds a native C++ LLVM policy that changes whether a call should be inlined. The agent supplies the patch; the operation returns rebuilt compiler tools through the [shared LLVM build contract](llvm-builds.md).

## Policy integration

A starting point is `DefaultInlineAdvisor::getAdviceImpl(CallBase &CB)` in `llvm/lib/Analysis/InlineAdvisor.cpp`. Verify its interface and callers against the selected LLVM revision. Modify that implementation or wire a project-specific advisor into its selection path. The [advisor guide](../../prompts/tools/advisor.md) defines investigation, policy design and evaluation.

Inspect the call site, caller/callee IR and available analyses. Preserve mandatory inline/no-inline decisions, legality handling and the advice lifecycle, including reporting transformation success or failure.

## Evaluation

Use the returned tools to compile the project with the intended pipeline and any required advisor-selection flags. Confirm the modified policy executes, then compare decisions, assembly, correctness and performance against the unmodified compiler. The Python operation builds LLVM; it does not run the policy or evaluate the project itself.

Deliver the accepted C++ policy in `llvm.patch` and its exposed parameters and selection flags in `config.json`. The compilation runner uses the shared patch/build path without a Python decision callback.
