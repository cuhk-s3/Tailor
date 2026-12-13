import assert from "node:assert/strict";
import test, {after} from "node:test";
import {compilerFixture} from "../llvm-fixture.ts";
import {mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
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
    });
test("both tuning targets support manual and delegated search without source edits", async () => {
  const plans: Plan[] = [];
  const registry = compilerTools({
    backend,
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
      ["tune_parameters", "tune_pass_order", "change_heuristic", "change_optimization"]);
  const tuneParams = (request: unknown) => call("tune_parameters", request);
  await tuneParams({mode: "manual", settings: [{name: "regalloc", value: "basic"}]});
  await tuneParams({
    mode: "automatic",
    tuner: "grid",
    budget: 2,
    space: [{name: "inline-threshold", min: 10, max: 30, step: 10}]
  });
  assert.deepEqual(plans.map(p => p.parameters), [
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
    budget: 8,
    stages: [{...stage, reorder: true}],
    reorderStages: false
  });
  assert.deepEqual(
      plans.slice(3).map(p => p.pipeline),
      ["function(sroa,instcombine)", "function(sroa,instcombine)", "function(instcombine,sroa)"]);
  assert.ok(plans.every(p => p.patch === "inherited"));
  assert.throws(() => backend.pipeline([{scope: "module", passes: ["extract-blocks"]}]));
  assert.equal(effectiveLevel("optimization", "tune_parameters"), "optimization");
  assert.equal(effectiveLevel("tuning", "change_heuristic"), "heuristic");
});

test(
    "source scopes check incremental tree changes, preserve the parent diff and protect the checkout",
    async t => {
      const root = await mkdtemp(join(tmpdir(), "compiler-scope-"));
      t.after(() => rm(root, {recursive: true, force: true}));
      const git = (...args: string[]) => command(["git", "-C", root, ...args]);
      await git("init", "-q");
      const cost = "llvm/lib/Analysis/InlineCost.cpp", backendFile = "llvm/lib/CodeGen/Other.cpp";
      for (const file of [cost, backendFile]) {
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
      const edit = await toolchain.change(base, {heuristic: "inlining"}, diff(cost, 1, 2));
      const child = await toolchain.change(edit, {region: "back-end"}, diff(backendFile, 1, 3));
      assert.ok(child.patch.includes(cost) && child.patch.includes(backendFile));
      const grandchild = await toolchain.change(child, {heuristic: "inlining"}, diff(cost, 2, 4));
      assert.match(grandchild.patch, /int value = 4/);
      const repaired = await toolchain.change(
          child, {heuristic: "inlining"}, diff(cost, 2, 4).replace("@@ -1 +1 @@", "@@ -7,2 +7,2 @@"));
      assert.equal(repaired.patch, grandchild.patch);
      const repeat = diff(cost, 1, 2)
                         .replace("+int value = 2;", "+int value = 2;\n+int value = 2;")
                         .replace("@@ -1 +1 @@", "@@ -1 +1,2 @@");
      const ambiguous = await toolchain.change(base, {heuristic: "inlining"}, repeat);
      await assert.rejects(
          toolchain.change(
              ambiguous, {heuristic: "inlining"},
              diff(cost, 2, 4).replace("@@ -1 +1 @@", "@@ -7,2 +7,2 @@")),
          /Retry the same change/);
      await assert.rejects(
          toolchain.change(edit, {heuristic: "inlining"}, diff(backendFile, 1, 3)), /scope/);
      await assert.rejects(
          toolchain.change(edit, {region: "middle-end"}, diff(backendFile, 1, 3)), /scope/);
      const add = (file: string) => `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+int pass;\n`;
      assert.match(
          (await toolchain.change(base, {region: "back-end"}, add("llvm/lib/CodeGen/New.cpp"))).patch,
          /New.cpp/);
      await assert.rejects(
          toolchain.change(base, {heuristic: "inlining"}, add("llvm/lib/Analysis/InlineAdvisor.cpp")),
          /scope/);
      const rename = `diff --git a/${cost} b/${cost}.moved\nsimilarity index 100%\nrename from ${
          cost}\nrename to ${cost}.moved\n`;
      await assert.rejects(toolchain.change(base, {heuristic: "inlining"}, rename), /scope/);
      assert.equal((await git("status", "--porcelain")).out, "");
    });

test("Optuna receives measured scores and pruned trials", async t => {
  try {
    await command(["optuna", "--version"]);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      t.skip("optional Optuna executable unavailable");
      return;
    }
    throw e;
  }
  const root = await mkdtemp(join(tmpdir(), "compiler-optuna-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  let calls = 0;
  await tune(
      "optuna", [{name: "threshold", size: 8}], 3, root, async () => ++calls === 1 ? undefined : 0.9);
  const {out} = await command([
    "optuna", "trials", "--storage", "sqlite:///" + join(root, "optuna.db"), "--study-name",
    "customization", "-f", "json"
  ]);
  const rows = JSON.parse(out);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].state, "PRUNED");
  for (const row of rows)
    if (row.state === "COMPLETE") assert.equal(row.value, 0.9);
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
          "change_optimization", {rationale: "replace transformation", evidence: ["input-0"]},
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
      assert.equal(published.proposal.evidence, undefined);
      assert.equal(published.best.analysis, undefined);
      assert.equal(published.best.ratio, recorded.best.ratio);
      assert.ok((await stat(join(s.options.work, "analysis/index.json"))).isFile());
      await assert.rejects(stat(join(s.options.output, "analysis")), {code: "ENOENT"});
    });
