# Common-error checklist

## LLVM options passed to the linker

CMake uses `CMAKE_C_FLAGS` for both compilation and linking. Putting `-mllvm` options there can produce an unused-argument warning during linking, which `-Werror` turns into a build failure. Apply this checklist when using LLVM options through a build system.

* [ ] Compile-only LLVM options are scoped to compilation, for example through `target_compile_options()`, rather than shared compile/link flags.
* [ ] Generated compile commands contain the intended LLVM options, and link commands exclude those compile-only options.
* [ ] If this routing caused a build failure, the integration is fixed before further candidates use it.
* [ ] If the build failed before correctness tests ran, the result records a build failure and tests as not run, rather than a correctness failure.

## Environment and integration failures

Apply these checks before charging a failed attempt to the [experiment budget](optimize.md).

* [ ] Diagnose whether the failure comes from the environment or integration, or from the candidate's actual compiler change; use an unchanged control when needed.
* [ ] Resolve tool paths and compatible versioned executables, such as `FileCheck-18` when `FileCheck` is absent; pass the resolved path to the test harness and rerun the check.
* [ ] Repair unsupported option spellings, compile/link flag routing and driver errors before retrying affected evaluations.
* [ ] Keep repair retries under the same candidate ID, with fresh attempt directories in scratch. Update the existing result after valid evaluation; do not spend an experiment on the repair or its retries.
* [ ] If repair cannot proceed, record a blocked, uncounted result and the concrete blocker. Do not report unrun tests as passed or as candidate correctness failures.
