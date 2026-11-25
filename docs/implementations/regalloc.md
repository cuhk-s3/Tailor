# Register allocation priority

`ops.load("regalloc")` builds a native C++ LLVM policy that changes which live interval the greedy allocator processes next. The agent supplies the patch; the operation returns rebuilt compiler tools through the [shared LLVM build contract](llvm-builds.md).

## Policy integration

A starting point is `DefaultPriorityAdvisor::getPriority` in `llvm/lib/CodeGen/RegAllocGreedy.cpp`. Verify its interface and callers against the selected LLVM revision. Modify that implementation or wire a project-specific advisor into its selection path. The [advisor guide](../../prompts/tools/advisor.md) defines investigation, policy design and evaluation.

Inspect live intervals, allocation stages and available machine analyses. Preserve the priority return type, queue semantics and allocator progress constraints; priority does not change register capacity or allocation legality.

## Evaluation

Use the returned tools to compile the project with the intended pipeline and any required advisor-selection flags. Confirm the modified policy executes, then compare decisions, assembly, correctness and performance against the unmodified compiler. The Python operation builds LLVM; it does not run the policy or evaluate the project itself.

Deliver the accepted C++ policy in `llvm.patch` and its exposed parameters and selection flags in `config.json`. The compilation runner uses the shared patch/build path without a Python decision callback.
