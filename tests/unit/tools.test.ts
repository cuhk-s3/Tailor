import assert from "node:assert/strict";
import test, {after} from "node:test";
import {compilerFixture} from "../llvm-fixture.ts";
import {mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {Value} from "typebox/value";
import {Session, type Plan, type Strategy} from "../../agent/session.ts";
import {argumentsFor} from "../../agent/compiler/llvm/build.ts";
import {command} from "../../agent/compiler/llvm/process.ts";
import {analysisCommand} from "../../agent/compiler/llvm/diagnostics.ts";
import {stage, textBytes} from "../../agent/compiler/llvm/evaluate.ts";
import {irStages, jobs} from "../../agent/compiler/llvm/driver.ts";
import {compilerTools} from "../../agent/tools/index.ts";
import {llvmBackend} from "../../agent/compiler/llvm/backend.ts";
import {tune} from "../../agent/tools/tuning/tuners.ts";
import {effectiveLevel} from "../../agent/compiler/customization.ts";

const fixture = await compilerFixture();
after(() => rm(fixture.root, {recursive: true, force: true}));
const backend = fixture.backend;
const base = backend.baseline("code-size");

test("analysis schemas separate ranking, comparison and document edits", () => {
  const tools = compilerTools({backend} as Session);
  const accepts = (name: string, args: object) =>
      Value.Check(tools.find(t => t.name === name)!.parameters, args);
  const diff = {reference: "baseline", current: "001.1", file: "main.c"};
  assert.ok(accepts("ir_diff", diff));
  assert.ok(accepts("ir_diff", {...diff, symbol: "main"}));
  assert.ok(!accepts("ir_diff", {...diff, symbol: "*"}));
  assert.ok(!accepts("ir_diff", {current: "001.1", file: "main.c"}));
  const verify =
      {diff: "diff-a", source: "%1", target: "%x", inputs: [{source: "%0", target: "%y"}]};
  assert.ok(accepts("verify_ir", verify));
  assert.ok(!accepts("verify_ir", {...verify, inputs: [{source: "%0"}]}));
  assert.ok(!accepts("verify_ir", {...verify, flags: ["--disable-undef-input"]}));
  assert.ok(accepts("analysis_overview", {}));
  assert.ok(!accepts("analysis_overview", {file: "*", limit: 10}));
  assert.ok(accepts("rank_functions", {}));
  assert.ok(!accepts("rank_functions", {symbol: "*"}));
  assert.ok(!accepts("rank_functions", {file: "*"}));
  assert.ok(accepts("write_shared_context", {notes: "First observation"}));
  assert.ok(!accepts("write_shared_context", {notes: "First observation", replace: " "}));
  assert.ok(!accepts("edit_shared_context", {after: "New observation"}));
  const unit = {build: "baseline", unit: "unit-1"};
  assert.ok(accepts("analyze_unit", unit));
  assert.ok(!accepts("analyze_unit", {...unit, compareTo: "baseline"}));
  assert.ok(
      accepts("compare_analysis", {current: "report-a", reference: "report-b", symbol: "main"}));
});

test("build substitutions preserve argv boundaries and measure text sections", () => {
  assert.deepEqual(
      argumentsFor(["{compiler}", "-B{build}"], {compiler: "/a b", build: "/c d"}), ["/a b", "-B/c d"]);
  assert.equal(textBytes(" .text  12  100\n.text.hot 4 112\n .rodata 9 124"), 16);
  assert.equal(textBytes("__text  40  120\n__const 5 160"), 40);
  assert.throws(() => textBytes("no sections"));
});
test(
    "native driver executes the selected pipeline on a C++ translation unit and rejects invalid passes",
    async t => {
      const root = await realpath(await mkdtemp(join(tmpdir(), "compiler-driver-")));
      t.after(() => rm(root, {recursive: true, force: true}));
      const llvm = fixture.backend.compiler, src = join(root, "a b.cc"), obj = join(root, "a b.o");
      await writeFile(src, "int twice(int x){return x+x;}\n");
      const argv = [
        llvm.executable, "--driver-mode=g++", "-O2", "-mllvm", "-inline-threshold=20", "-c", src, "-o",
        obj
      ];
      const job = jobs((await command([...argv, "-###"])).err)[0];
      const stages = irStages(job, "raw.bc", "opt.bc")!;
      assert.deepEqual(stages.llvmOptions, ["-inline-threshold=20"]);
      assert.equal(stages.backend.at(-1), "opt.bc");
      assert.ok(stages.frontend.includes(job[job.indexOf("-triple") + 1]));
      const cfg = join(root, "driver.json"), trace = join(root, "trace");
      const driver = fileURLToPath(new URL("../../agent/compiler/llvm/driver.ts", import.meta.url));
      const settings = {
        clang: llvm.executable,
        opt: join(dirname(llvm.executable), "opt"),
        trace,
        flags: ["-O2", "-mllvm", "-inline-threshold=20"],
        pipeline: "function(instcombine,simplifycfg)"
      };
      await writeFile(cfg, JSON.stringify(settings));
      await command([process.execPath, driver, cfg, "c++", "-c", src, "-o", obj]);
      assert.ok((await stat(obj)).size > 0);
      assert.equal(
          JSON.parse((await readFile(trace, "utf8")).trim().split("\n").at(-1)!).pipeline,
          settings.pipeline);
      await writeFile(cfg, JSON.stringify({...settings, pipeline: "nonexistent-pass"}));
      await assert.rejects(
          command([process.execPath, driver, cfg, "c++", "-c", src, "-o", obj]), /nonexistent-pass/);
    });

test("LLVM diagnostics report target instruction costs, inline decisions and machine IR", async t => {
  const root = await mkdtemp(join(tmpdir(), "compiler-diagnostics-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const {executable: clang} = fixture.backend.compiler;
  const file = join(root, "calls.bc");
  await command(
      [clang, "-x", "c", "-", "-O2", "-Xclang", "-disable-llvm-passes", "-emit-llvm", "-c", "-o", file],
      {input: "int twice(int x){return x+x;} int caller(int y){return twice(y);}"});
  for (const [view, pattern] of [
           ["ir", /define .*@caller/], ["instruction-cost", /cost of/], ["inline-cost", /twice/],
           ["mir-after-greedy", /body:/]] as const) {
    const {out, err} = await command(analysisCommand(dirname(clang), file, {view}));
    assert.match(out + err, pattern, view);
  }
});

test(
    "a delivered build forwards discovered driver, frontend and LLVM options with exact argument boundaries",
    async t => {
      const root = await realpath(await mkdtemp(join(tmpdir(), "compiler-options-")));
      t.after(() => rm(root, {recursive: true, force: true}));
      await writeFile(
          join(root, "flags.c"),
          "#if DRIVER_VALUE != 3 || FRONT_VALUE != 7 || RAW_VALUE != 2\n#error missing compiler arguments\n#endif\nint f(void){return 1;}");
      const plan = backend.configure(base, {
        "driver:-D <macro>=<value>": "DRIVER_VALUE=3",
        "frontend:-D <macro>=<value>": "FRONT_VALUE=7",
        "unroll-threshold": 41,
        "driver:argv": ["-D", "FIRST=1", "-D", "RAW_VALUE=2"],
      });
      const bundle = join(root, "bundle"), work = join(root, "work");
      await stage(
          {
            compiler: backend.compiler,
            objective: "code-size",
            project: root,
            recipe: {build: [["{compiler}", "-c", "flags.c", "-o", "{build}/flags.o"]], tests: []}
          },
          plan, bundle);
      await command([process.execPath, join(bundle, "run.ts"), "--work-dir", work]);
      assert.ok((await stat(join(work, "build/flags.o"))).size > 0);
      const trace =
          JSON.parse((await readFile(join(work, "invocations.jsonl"), "utf8")).split("\n")[0]).argv;
      assert.ok(trace.includes("--unroll-threshold=41"));
      assert.deepEqual(backend.configure(plan, {"driver:argv": []}).parameters["driver:argv"], []);
      assert.deepEqual(
          backend.configure(base, {"llvm:argv": ["-unroll-threshold=5"]}).parameters["llvm:argv"],
          ["-mllvm", "-unroll-threshold=5"]);
      const tool = compilerTools({backend} as Session).find(t => t.name === "compiler_capabilities")!;
      const result = await tool.execute(
          "call", {scope: "llvm", query: "unroll", limit: 1} as never, undefined, undefined,
          {} as never);
      const catalog = JSON.parse(result.content[0].type === "text" ? result.content[0].text : "");
      assert.equal(Object.keys(catalog.parameters).length, 1);
      assert.ok(catalog.total > 1 && catalog.nextOffset === 1);
      const both = await tool.execute(
          "call", {query: "regalloc", limit: 2} as never, undefined, undefined, {} as never);
      const page = JSON.parse(both.content[0].type === "text" ? both.content[0].text : "");
      assert.deepEqual(Object.keys(page.parameters).sort(), ["llc:regalloc", "regalloc"]);
    });
test("llc parameters reach only code generation and survive bundle delivery", async t => {
  const project = await realpath(await mkdtemp(join(tmpdir(), "llc-options-")));
  t.after(() => rm(project, {recursive: true, force: true}));
  await writeFile(join(project, "main.c"), "int other(void); int main(void){return other()!=2;}");
  await writeFile(join(project, "other.c"), "int other(void){return 2;}");
  const help = await command(
      [join(dirname(backend.compiler.executable), "llc"), "--help-hidden"], {captureLimit: Infinity});
  const advertised = [...help.out.matchAll(/^\s+(-{1,2}[\w-]+)(?=[= <\[])/gm)].map(match => match[1]);
  assert.ok(advertised.length > 0);
  for (const flag of advertised) assert.ok(backend.parameters["llc:" + flag.replace(/^-+/, "")], flag);
  const global = backend.configure(base, {"llc:O": 2, "llc:argv": ["-verify-machineinstrs"]});
  const local = backend.configure(global, {"llc:O": 0, "llc:frame-pointer": "all"}, ["other.c"]);
  const plan = {...local, filePipelines: {"other.c": "function(instcombine)"}};
  const dir = join(project, "bundle"), work = join(project, "work");
  await stage(
      {
        compiler: backend.compiler,
        objective: "code-size",
        project,
        recipe: {build: [["{compiler}", "-fPIC", "main.c", "other.c", "-o", "{build}/app"]], tests: []}
      },
      plan, dir);
  await command([process.execPath, join(dir, "run.ts"), "--work-dir", work]);
  await command([join(work, "build/app")]);
  const rows = (await readFile(join(work, "invocations.jsonl"), "utf8"))
                   .trim()
                   .split("\n")
                   .map(line => JSON.parse(line));
  for (const [name, level] of [["main.c", "2"], ["other.c", "0"]]) {
    const flags =
        rows.find(row => row.input === name || row.input === join(project, name)).llcOptions as string[];
    assert.equal(flags[flags.indexOf("-O") + 1], level);
    assert.ok(flags.includes("-verify-machineinstrs") && flags.includes("-relocation-model=pic"));
    assert.equal(flags.includes("--frame-pointer=all"), name === "other.c");
  }
});
test("both tuning targets support manual and delegated search without source edits", async () => {
  const plans: Plan[] = [];
  const registry = compilerTools({
    backend,
    analysis: {projectFiles: async (files: string[]) => files.map(f => f.replace(/^\{project\}\//, ""))},
    experiment: async (_m: string, _p: unknown, run: Strategy) =>
        run({...base, patch: "inherited"},
            async p => {
              plans.push(p);
              return 1;
            },
            "unused")
  } as unknown as Session);
  const call = (name: string, request: unknown) => registry.find(t => t.name === name)!.execute(
      "call", {rationale: "test", request} as never, undefined, undefined, {} as never);
  assert.deepEqual(
      registry.map(t => t.name).filter(n => n.startsWith("tune_") || n.startsWith("change_")),
      ["tune_parameters", "tune_pass_order", "change_policy", "change_optimization"]);
  const tuneParams = (request: unknown) => call("tune_parameters", request);
  await tuneParams({mode: "manual", settings: [{name: "regalloc", value: "basic"}]});
  await tuneParams({
    mode: "automatic",
    tuner: "grid",
    budget: 15,
    space: [{name: "inline-threshold", min: 10, max: 150, step: 10}]
  });
  assert.deepEqual(plans.slice(0, 3).map(p => p.parameters), [
    {regalloc: ["-mllvm", "--regalloc=basic"]},
    {"inline-threshold": ["-mllvm", "--inline-threshold=10"]},
    {"inline-threshold": ["-mllvm", "--inline-threshold=20"]}
  ]);
  await assert.rejects(
      tuneParams({mode: "manual", settings: [{name: "fast-math", value: true}]}), /Unknown/);
  const stage = {scope: "function", passes: ["sroa", "instcombine"]};
  await call("tune_pass_order", {mode: "manual", order: [stage]});
  await call("tune_pass_order", {
    mode: "automatic",
    tuner: "grid",
    budget: 15,
    stages: [{...stage, passes: [...stage.passes, "simplifycfg", "gvn"], reorder: true}],
    reorderStages: false
  });
  assert.equal(plans[16].pipeline, "function(sroa,instcombine)");
  assert.equal(new Set(plans.slice(17).map(p => p.pipeline)).size, 24);
  const fileTarget = {scope: "file", files: ["{project}/hot.c"]};
  const fileStart = plans.length;
  await call("tune_pass_order", {
    mode: "automatic",
    tuner: "grid",
    budget: 15,
    target: fileTarget,
    reorderStages: false,
    stages: [{...stage, passes: [...stage.passes, "simplifycfg", "gvn"], reorder: true}]
  });
  const local = plans.slice(fileStart);
  assert.equal(new Set(local.map(plan => plan.filePipelines!["hot.c"])).size, 24);
  assert.ok(local.every(plan => plan.pipeline === undefined));
  const repeated = {...stage, passes: ["sroa", "instcombine", "sroa", "instcombine"], reorder: true};
  const search = {mode: "automatic", tuner: "grid", budget: 32, reorderStages: false};
  const repeatedStart = plans.length;
  await call("tune_pass_order", {...search, stages: [repeated]});
  assert.equal(plans.length - repeatedStart, 6);
  const before = plans.length;
  await call(
      "tune_pass_order", {...search, stages: [{...repeated, passes: [...repeated.passes, "gvn"]}]});
  assert.equal(plans.length - before, 30);
  assert.equal(new Set(plans.slice(before).map(plan => plan.pipeline)).size, 30);
  const moduleStage = {scope: "module", passes: ["globaldce"], reorder: false};
  const singletonStart = plans.length;
  await call("tune_pass_order", {
    ...search,
    reorderStages: true,
    stages: [moduleStage, {...moduleStage, passes: ["globaldce", "globaldce"]}, moduleStage, moduleStage]
  });
  assert.equal(plans.length - singletonStart, 1);
  const exhaustiveStart = plans.length;
  await tuneParams({
    mode: "automatic",
    tuner: "grid",
    space: [
      {name: "inline-threshold", min: 0, max: 64, step: 1},
      {name: "inline-cold-callsite-threshold", values: [10, 20]}
    ]
  });
  assert.equal(plans.length - exhaustiveStart, 130);
  await tuneParams({
    mode: "automatic",
    tuner: "grid",
    budget: 15,
    space: [
      {name: "inline-threshold", files: ["a.c", "b.c"], min: 1, max: 5, step: 1},
      {name: "inline-threshold", values: [10, 20, 30]}
    ]
  });
  for (const plan of plans.slice(-15)) {
    assert.deepEqual(plan.fileParameters!["a.c"], plan.fileParameters!["b.c"]);
    assert.notDeepEqual(
        plan.parameters["inline-threshold"], plan.fileParameters!["a.c"]["inline-threshold"]);
  }
  const mixed = plans.length;
  await tuneParams({
    mode: "automatic",
    tuner: "grid",
    space: [{name: "inline-threshold", values: [10, 20]}, {name: "llc:O", files: ["a.c"], values: [1, 2]}]
  });
  assert.deepEqual(
      plans.slice(mixed).map(
          plan => [plan.parameters["inline-threshold"], plan.fileParameters!["a.c"]["llc:O"]]),
      [
        [["-mllvm", "--inline-threshold=10"], ["-O", "1"]],
        [["-mllvm", "--inline-threshold=20"], ["-O", "1"]],
        [["-mllvm", "--inline-threshold=10"], ["-O", "2"]],
        [["-mllvm", "--inline-threshold=20"], ["-O", "2"]]
      ]);
  assert.ok(plans.every(p => p.patch === "inherited"));
  assert.throws(() => backend.pipeline([{scope: "module", passes: ["extract-blocks"]}]));
  assert.equal(effectiveLevel("optimization", "tune_parameters"), "optimization");
  assert.equal(effectiveLevel("tuning", "change_policy"), "policy");
  assert.equal(effectiveLevel("policy", "tune_parameters"), "policy");
  assert.equal(effectiveLevel("optimization", "change_policy"), "optimization");
  assert.equal(effectiveLevel("heuristic", "tune_parameters"), "policy");
});

test(
    "source scopes check incremental tree changes, preserve the parent diff and protect the checkout",
    async t => {
      const root = await mkdtemp(join(tmpdir(), "compiler-scope-"));
      t.after(() => rm(root, {recursive: true, force: true}));
      const git = (...args: string[]) => command(["git", "-C", root, ...args]);
      await git("init", "-q");
      const cost = "llvm/lib/Analysis/InlineCost.cpp", backendFile = "llvm/lib/CodeGen/Other.cpp";
      const pipelines = "llvm/lib/Passes/PassBuilderPipelines.cpp";
      for (const file of [cost, backendFile, pipelines]) {
        await mkdir(dirname(join(root, file)), {recursive: true});
        await writeFile(join(root, file), "int value = 1;\n");
      }
      await git("add", ".");
      await git(
          "-c", "user.name=Fixture", "-c", "user.email=test@example.com", "commit", "-qm", "fixture");
      const toolchain = llvmBackend({
        executable: "clang",
        version: "fixture",
        source: root,
        revision: (await git("rev-parse", "HEAD")).out.trim()
      });
      const diff = (file: string, a: number, b: number) =>
          `--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-int value = ${a};\n+int value = ${b};\n`;
      const edit = await toolchain.change(base, {regions: ["middle-end"]}, diff(cost, 1, 2));
      const child = await toolchain.change(edit, {regions: ["back-end"]}, diff(backendFile, 1, 3));
      assert.ok(child.patch.includes(cost) && child.patch.includes(backendFile));
      const scope = {functionTarget: {file: "hot.c", symbol: "hot"}};
      const scoped =
          await toolchain.change({...child, pipeline: "default<O2>"}, scope, diff(pipelines, 1, 2));
      assert.deepEqual(scoped.functionTargets, {"hot.c": ["hot"]});
      assert.deepEqual(scoped.filePipelines, {"hot.c": null});
      assert.equal(scoped.pipeline, "default<O2>");
      assert.ok(scoped.patch.includes(cost));
      await assert.rejects(toolchain.change(scoped, scope, diff(cost, 2, 4)), /scope/);
      const grandchild = await toolchain.change(child, {regions: ["middle-end"]}, diff(cost, 2, 4));
      assert.match(grandchild.patch, /int value = 4/);
      const repaired = await toolchain.change(
          child, {regions: ["middle-end"]},
          diff(cost, 2, 4).replace("@@ -1 +1 @@", "@@ -7,2 +7,2 @@"));
      assert.equal(repaired.patch, grandchild.patch);
      const repeat = diff(cost, 1, 2)
                         .replace("+int value = 2;", "+int value = 2;\n+int value = 2;")
                         .replace("@@ -1 +1 @@", "@@ -1 +1,2 @@");
      const ambiguous = await toolchain.change(base, {regions: ["middle-end"]}, repeat);
      const short = repeat.replace("+1,2 @@", "+1 @@");
      const complete = await toolchain.change(base, {regions: ["middle-end"]}, short);
      assert.equal(complete.patch, ambiguous.patch);
      await assert.rejects(
          toolchain.change(
              ambiguous, {regions: ["middle-end"]},
              diff(cost, 2, 4).replace("@@ -1 +1 @@", "@@ -7,2 +7,2 @@")),
          /Retry the same change/);
      await assert.rejects(
          toolchain.change(edit, {regions: ["middle-end"]}, diff(backendFile, 1, 3)), /scope/);
      const add = (file: string) => `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+int pass;\n`;
      assert.match(
          (await toolchain.change(base, {regions: ["back-end"]}, add("llvm/lib/CodeGen/New.cpp")))
              .patch,
          /New.cpp/);
      const newFile = add("llvm/lib/CodeGen/New.cpp").replace("+1 @@", "+1,9 @@");
      const recounted = await toolchain.change(base, {regions: ["back-end"]}, newFile);
      assert.match(recounted.patch, /@@ -0,0 \+1 @@/);
      const header = "llvm/include/llvm/CodeGen/RegAllocEvictionAdvisor.h";
      const patch = diff(cost, 1, 2) + add(header);
      const both = await toolchain.change(base, {regions: ["middle-end", "back-end"]}, patch);
      assert.ok(both.patch.includes(header) && both.patch.includes(cost));
      await assert.rejects(toolchain.change(base, {regions: ["middle-end"]}, patch), /scope/);
      for (const path of ["llvm/lib/Analysis/notes.txt", "llvm/tools/opt/Main.cpp"])
        await assert.rejects(toolchain.change(base, {regions: ["middle-end"]}, add(path)), /scope/);
      const rename = `diff --git a/${cost} b/${cost}.moved\nsimilarity index 100%\nrename from ${
          cost}\nrename to ${cost}.moved\n`;
      await assert.rejects(toolchain.change(base, {regions: ["middle-end"]}, rename), /scope/);
      assert.equal((await git("status", "--porcelain")).out, "");
    });

test("policy modes share optional parameter declarations and search", () => {
  const tools = compilerTools({backend} as Session);
  const schema = tools.find(t => t.name === "change_policy")!.parameters;
  const proposal = {
    policy: "address-use",
    regions: ["back-end"],
    rationale: "protect address operands",
    invariant: "preserve legal register classes",
    diff: "patch"
  };
  for (const mode of ["decision", "heuristic"]) {
    const fixed = {...proposal, mode};
    assert.ok(Value.Check(schema, fixed));
    const parameters = [{name: "factor", defaultValue: 0.65}];
    const space = [{name: "factor", values: [0.25, 0.65, 1]}];
    assert.ok(Value.Check(schema, {...fixed, parameters}));
    assert.ok(Value.Check(schema, {...fixed, parameters, search: {tuner: "grid", space}}));
    assert.ok(
        Value.Check(schema, {...fixed, parameters, search: {tuner: "optuna", budget: 2, space}}));
    assert.ok(!Value.Check(schema, {...fixed, search: {tuner: "optuna", space}}));
  }
  assert.equal(Value.Check(schema, proposal), false);
  assert.ok(!Value.Check(schema, {...proposal, mode: "hybrid"}));
  assert.ok(!Value.Check(schema, {...proposal, mode: "decision", regions: []}));
  assert.ok(!Value.Check(schema, {...proposal, mode: "decision", regions: ["frontend"]}));
});

test("Optuna receives measured scores and pruned trials", async t => {
  try {
    await command(["python3", "-c", "import optuna"]);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" ||
        String(e).includes("No module named 'optuna'")) {
      t.skip("optional Optuna Python package unavailable");
      return;
    }
    throw e;
  }
  const root = await mkdtemp(join(tmpdir(), "compiler-optuna-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const points = new Set<number>();
  // Many positional proposals render the same pipeline. Each distinct replacement must
  // receive its own score in the study.
  const axes = [{name: "position", size: 1000}];
  const identity = ([point]: number[]) => String(Math.min(14, point));
  const fallback = function*() {
    for (let i = 0; i < 15; i++) yield [i];
  };
  await assert.rejects(tune("optuna", axes, 0, root, async () => 0), /budget/);
  const smallDir = join(root, "small");
  await mkdir(smallDir);
  const small: number[] = [];
  const warning = await tune("optuna", [{name: "small", size: 2}], 99, smallDir, async ([i]) => {
    small.push(i);
    return i;
  });
  assert.deepEqual(small.sort(), [0, 1]);
  assert.match(warning!, /startup sampling/);
  const patchlessDir = join(root, "one-pass");
  await mkdir(patchlessDir);
  const tool = compilerTools({
                 backend,
                 experiment: async (_m: string, _p: unknown, run: Strategy) => {
                   const warning = await run(base, async () => 1, patchlessDir);
                   return {remaining: 0, warning};
                 }
               } as unknown as Session)
                   .find(t => t.name === "tune_pass_order")!;
  const result = await tool.execute(
      "one", {
        rationale: "Sample one pass order",
        request: {
          mode: "automatic",
          tuner: "optuna",
          budget: 1,
          reorderStages: false,
          stages: [{scope: "function", passes: ["sroa"], reorder: false}]
        }
      } as never,
      undefined, undefined, {} as never);
  assert.match(JSON.stringify(result.content), /10 trials for startup/);
  const adaptive = await tune("optuna", axes, 15, root, async ([point]) => {
    const pipeline = Number(identity([point]));
    assert.ok(!points.has(pipeline));
    points.add(pipeline);
    return points.size === 1 ? undefined : pipeline;
  }, undefined, {key: identity, points: fallback});
  assert.equal(adaptive, undefined);
  assert.equal(points.size, 15);
  const {out} = await command([
    "python3", "-c",
    [
      "import json, optuna, sys",
      "s = optuna.load_study(storage=sys.argv[1], study_name='customization')",
      "print(json.dumps([dict(state=t.state.name, value=t.value, params=t.params) for t in s.trials]))"
    ].join("\n"),
    "sqlite:///" + join(root, "optuna.db")
  ]);
  const rows = JSON.parse(out);
  assert.equal(rows[0].state, "PRUNED");
  for (const row of rows)
    if (row.state === "COMPLETE") assert.equal(row.value, Math.min(14, row.params.position));
});

test(
    "the session preserves the effective level through tuning and delivery with an injected backend",
    async t => {
      const root = await mkdtemp(join(tmpdir(), "compiler-levels-"));
      t.after(() => rm(root, {recursive: true, force: true}));
      const fixture = {
        ...backend,
        name: "fixture",
        async measure(_setup: unknown, plan: Plan, dir: string) {
          const bundle = join(dir, "bundle");
          await mkdir(bundle);
          const ratio = plan.level === "baseline" ? 1 : (plan.parameters.factor ? 0.7 : 0.8);
          return {baseline: 100, candidate: 100 * ratio, ratio, bundle, analysis: {control: dir}};
        }
      };
      const s = await Session.create(
          {
            project: root,
            work: join(root, "work"),
            output: join(root, "out"),
            limit: 2,
            objective: "code-size",
            context: [fileURLToPath(import.meta.url)]
          },
          fixture);
      await s.establish({build: [["{compiler}"]], tests: [["check"]], artifact: "{build}/app"});
      const first = await s.experiment(
          "change_optimization",
          {parent: "baseline", rationale: "replace transformation", evidence: ["input-0"]},
          async (parent, sample) => {
            await sample({...parent, patch: "fixture change"});
          });
      assert.equal(s.remaining, 1);
      await assert.rejects(s.finish(), /remaining 1 experiment/);
      await assert.rejects(stat(s.options.output), {code: "ENOENT"});
      const second = await s.experiment(
          "tune_parameters", {parent: first.trial.id, rationale: "tune its threshold"},
          async (parent, sample) => {
            await sample({...parent, parameters: {factor: "2"}});
          });
      assert.equal(second.trial.level, "optimization");
      const result = await s.finish();
      assert.equal(result.experiments, 2);
      assert.equal(result.level, "optimization");
      assert.equal(result.backend, "fixture");
      assert.equal(result.candidate, second.trial.id);
      const history = async (dir: string) =>
          JSON.parse(await readFile(join(dir, "candidates.json"), "utf8"));
      const [recorded] = await history(s.options.work), [published] = await history(s.options.output);
      assert.deepEqual(recorded.proposal.evidence, ["input-0"]);
      assert.ok(recorded.best.analysis);
      const index = JSON.parse(await readFile(join(s.options.output, "evidence.json"), "utf8"));
      assert.deepEqual(published.proposal.evidence, [index.inputs[0].id]);
      assert.equal(published.best.analysis, undefined);
      assert.equal(published.best.ratio, recorded.best.ratio);
      assert.ok((await stat(join(s.options.work, "analysis/index.json"))).isFile());
      await assert.rejects(stat(join(s.options.output, "analysis")), {code: "ENOENT"});
    });
