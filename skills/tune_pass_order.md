# Tune pass order

One pass can expose or eliminate patterns another pass needs. Identify an intermediate representation that should exist when a particular pass runs. For example, scalar replacement can make aggregate fields visible to later simplification. Check whether the expected simplification survives lowering.

## Project and file pipelines

Use `compiler_capabilities` to find supported pass spellings. A stage's `scope` selects the LLVM pass manager. The request's `target` selects the project or measured source files. A function stage visits eligible functions throughout each selected module.

Use automatic mode to explore dependency-compatible orders. Set `reorder` within stages and `reorderStages` across stages independently. Keep prerequisite order fixed where necessary. Each permutation preserves membership and nesting. Grid enumerates distinct pipelines, so estimate factorial growth before launching it. Optuna samples up to its budget and uses the first 10 trials for startup. Use manual mode when evidence supports a specific sequence and cite it in the rationale.

## One named function

For a local change to Clang's default pipeline, use `request.mode="patch"` and `request.target.scope="function"`. Get `request.target.file` and the exact IR linkage name for `request.target.symbol` from baseline evidence with `rank_functions`. Explain why this function needs a different sequence.

Supply an incremental unified diff in `request.diff` editing only `llvm/lib/Passes/PassBuilderPipelines.cpp`. Add, remove or reorder existing passes. Match both translation unit and linkage name in the patch and preserve the surrounding pipeline elsewhere. A source change to the default module pipeline as a whole belongs in `change_optimization` with the middle-end region.

Each patch measures one candidate. The file switches to the patched native pipeline, replacing any inherited explicit opt sequence for that file. Choose a parent already using the native pipeline there to isolate the edit.

Compare paired `passes.log` traces for the selected function and a neighbor. Use the sibling `unit.json` to identify the file. Record missing evidence if the symbol or expected passes are absent. Check the emitted code and whole-project result even when the trace shows the intended order.
