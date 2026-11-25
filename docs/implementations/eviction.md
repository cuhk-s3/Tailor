# Register eviction

`ops.load("eviction")` builds a native C++ LLVM policy that changes which existing allocations may be displaced for a live interval. The agent supplies the patch; the operation returns rebuilt compiler tools through the [shared LLVM build contract](llvm-builds.md).

## Policy integration

A starting point is `DefaultEvictionAdvisor::tryFindEvictionCandidate` in `llvm/lib/CodeGen/RegAllocEvictionAdvisor.cpp`. Verify its interface and callers against the selected LLVM revision. Modify that implementation or wire a project-specific advisor into its selection path. The [advisor guide](../../prompts/tools/advisor.md) defines investigation, policy design and evaluation.

Inspect candidate physical registers, interference, live intervals and available machine analyses. Preserve register-class and reserved-register constraints, fixed interference checks, eviction-cascade safeguards and the no-candidate fallback.

## Evaluation

Use the returned tools to compile the project with the intended pipeline and any required advisor-selection flags. Confirm the modified policy executes, then compare decisions, assembly, correctness and performance against the unmodified compiler. The Python operation builds LLVM; it does not run the policy or evaluate the project itself.

Deliver the accepted C++ policy in `llvm.patch` and its exposed parameters and selection flags in `config.json`. The compilation runner uses the shared patch/build path without a Python decision callback.
