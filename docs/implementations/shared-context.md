# Shared context and trial directories

Shared context is a session-local pool of evidence available to every optimization method. An agent can compare an IR profitability estimate with register allocation, final instructions and measured bytes for the same function. A later trial can use that comparison to design and test a mid-end cost model. The offline observation informs the model; the implemented decision must use features available when its pass runs.

## Supply and collect evidence

Pass one `--shared-context FILE` per existing artifact. The launcher copies the files before starting the agent and records their original paths in `shared_context/inputs.json`. Inputs with the same filename have separate snapshots.

```sh
python cli.py -C third_party/zlib --max-experiments 20 \
  --shared-context /tmp/inflate.opt.yaml --shared-context /tmp/inflate.s
```

The agent reads the input manifest, checks the target, compiler revision and flags against the baseline, and writes observations to `shared_context/findings/`. Use a Markdown file per finding with a descriptive name. State the compiler stage, function or other subject, build conditions and what was observed. Link to the raw evidence in its owning trial, baseline or input snapshot using relative paths. Capture additional IR, MIR, optimization remarks, disassembly or evaluation data when an unanswered question warrants it.

For example, if a lowered loop spills, link the loop's vectorization remark and disassembly from the same build in one finding. A later trial can cite that finding in its analysis, test whether register pressure predicts the spill and publish the measured result. Searching the pool by function, pass or target reveals evidence collected at different stages.

## Locate a trial

```text
session/
  candidates.json          # live history in registration order
  baseline/                # fixed baseline, shared drivers and controls
  shared_context/
    inputs.json
    inputs/                # supplied files, when present
    findings/
  trials/
    001/                   # analysis, builds, logs and results for candidate 1
    002/
  validation/              # final reproduction and correctness checks
  bundle/                  # staged delivery
```

Call `utils.session.record_candidate(work_dir, candidate)` with a pending record in the delivery schema before running the experiment. It returns the numbered directory assigned to that candidate ID. Save the hypothesis and the evidence it uses in `analysis.md` there. Pass fresh child paths to operations and evaluators that create their own output directories. Complete the record by calling the same function with its result. Row 1 of `candidates.json` maps to `trials/001/`; updating an ID preserves its row and directory.

Twenty distinct candidates produce twenty directories. Retries and samples from one autotune invocation stay inside the owning trial. Baseline analysis, shared evidence and final validation have their own locations and consume no trial numbers. The delivered compiler bundle uses the existing output format and can run independently of the evidence pool.
