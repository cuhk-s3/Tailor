# Design a project-specific cost model

LLVM makes optimization decisions using cost estimates distributed across its passes and target-specific interfaces. Many of these estimates rely on hand-written heuristics and empirically chosen constants, which can miss how a transformation affects the final machine code for a particular project and target. Instruction selection, register allocation and later optimizations can change the resulting code size or runtime, so an apparently profitable decision may worsen the selected metric. The goal is to close this gap between predicted cost and measured impact: use assembly evidence and controlled experiments to redesign the relevant estimates into a project-specific cost model.

## Objective and scope

Change how LLVM prices alternatives that an existing optimization already knows how to generate legally. The model may revise constants or formulas, derive new features, or replace a profitability heuristic. In TargetTransformInfo (TTI), this scope covers cost queries. Preserve the candidate patterns, legality checks and code that emits the selected rewrite. For example, the model can estimate the byte cost of an outlined call. Teaching the outliner to move stack accesses and repair their addresses belongs to a transformation patch.

The tool builds the proposed LLVM changes; the agent owns model design, assembly analysis and validation. API and build details are documented in the [operation contract](../../docs/implementations/cost-model.md).

## Investigate all costs starting from assembly

Start from the project's generated assembly, disassembling artifacts with tools such as `llvm-objdump` as needed. Investigate **all** cost models and cost-based decisions in the active compilation pipeline, including rejected optimizations; do not stop at familiar constants or promising examples. Connect assembly with optimization remarks, before/after IR or MIR, and the LLVM implementation to understand each decision's actual inputs, cost calculation and threshold. Add focused diagnostics when these values are unavailable.

Compare predicted effects with the resulting instructions and the measured objective, accounting for downstream optimizations. Record each cost's findings and any evidence gaps in scratch. Use controlled alternatives to identify inaccurate estimates or missing context, then select model changes supported by that evidence. Investigate every cost; modify only those that warrant it.

## Design and implement the model

Use the findings to revise constants, formulas, context conditions or features. When one constant helps some patterns but harms others, model the missing distinction instead of repeatedly tuning that constant. Use only information available at the decision point, preserve transformation legality and unrelated behavior, and avoid hard-coded benchmark identities.

Review the estimate and its callers. Identify the existing legality check that still guards the selected transformation, and test decisions on both sides of the new profitability boundary. Record approximation errors separately from observed wrong code. Explain the proposed rule and expected decision changes. Implement a focused LLVM patch, format the code and add regression tests, including boundary cases. Evaluate gains in the selected metric and compilation overhead against the existing model.

## Build, evaluate and refine

Build an unmodified control and the proposed model from the same LLVM commit with matching toolchain settings. A compiler version string alone does not prove that a local source tree matches an installed binary. Keep the session's original baseline and workload fixed; if the unmodified source build differs from it, explain that discrepancy separately so a compiler-build difference is not credited to the model.

Use the modified compiler for evaluation and confirm that the intended changes are active. A successful LLVM build is not a successful model experiment. Verify that the intended cost calculation and decisions changed, then run project correctness checks and measure the selected metric on the complete workload. Use consistent inputs and measurement conditions, repeat measurements to assess noise, and evaluate local regressions as well as the overall result; an aggregate improvement does not prove each prediction became more accurate.

Follow the [shared workflow](../optimize.md) for experiment accounting, result recording and delivery. Preserve the accepted model changes and enough configuration to reproduce the validated compiler behavior.
