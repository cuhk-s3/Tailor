# Change optimization

Use this method when the compiler needs a different transformation or lowering to produce the desired code. For example, changing how an existing combine is ranked is a policy change. Recognizing an additional equivalent expression and rewriting it requires a transformation change.

## Define the rewrite

Describe the input pattern, expected output and conditions under which they have equivalent behavior. Work backward from measured IR or machine code to the stage where the required information is available. Check the pinned source for an existing implementation you can extend.

Choose one `region` from `compiler_capabilities`. The middle end can change analysis, IR transformations and pass registration. The back end can change lowering, machine instructions and target-specific rules. Compose changes in different regions through measured parents.

## Bound the effect

State the semantic or machine invariant in the proposal. For an IR rewrite, check relevant overflow flags, poison, aliasing and memory effects. For a machine rewrite, check instruction constraints, implicit operands and target features. Preserve analysis validity and convergence when rewriting repeatedly.

If the observation only holds for particular project code, implement the file or function guard inside the patch. Preserve behavior on unmatched inputs. A specialized workload can justify a profitability assumption. Any semantic precondition still needs proof or a guard.

## Validate the result

For a small integer rewrite, you can use `ir_diff` on the parent and candidate function, then `verify_ir` with Alive2. See `analysis.md` for input mapping and proof scope.

Identify which frozen checks exercise the changed behavior and which boundary cases they miss. Compare emitted code for a matching case, a nearby case that should remain unchanged and the measured parent. Follow the effect through later passes. A local simplification can disappear before code generation or increase the cost of another optimization.
