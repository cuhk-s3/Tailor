import assert from "node:assert/strict";
import test from "node:test";
import {cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {join, dirname} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
import {SharedAnalysis, deltas} from "../../agent/analysis.ts";
import {llvmAnalysis} from "../../agent/compiler/llvm/remarks.ts";
import {compilerFixture} from "../llvm-fixture.ts";
import {command} from "../../agent/compiler/llvm/process.ts";

test("join actual pass decisions with final codegen, paired measurements and external evidence", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "analysis-feedback-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const fixture = await compilerFixture();
  t.after(() => rm(fixture.root, {recursive: true, force: true}));
  const llvm = fixture.backend.compiler;
  const source = join(root, "loop.c");
  await writeFile(
      source,
      "static int twice(int x){return x+x;} void kernel(int *p,int n){for(int i=0;i<n;i++)p[i]=twice(p[i]);}");
  const inputs = join(root, "inputs");
  await mkdir(inputs);
  await writeFile(
      join(inputs, "0-notes.opt.yaml"),
      "--- !Missed\nPass: loop-vectorize\nName: Dependence\nFunction: kernel\nArgs: []\n...\n");
  await command([llvm.executable, "-O2", "-S", source, "-o", join(inputs, "1-build.s")]);
  const driver = fileURLToPath(new URL("../../agent/compiler/llvm/driver.ts", import.meta.url));
  async function compile(name: string, pipeline?: string) {
    const dir = join(root, name), analysis = join(dir, "analysis");
    await mkdir(analysis, {recursive: true});
    const cfg = join(dir, "driver.json");
    await writeFile(cfg, JSON.stringify({
      clang: llvm.executable,
      opt: join(dirname(llvm.executable), "opt"),
      trace: join(dir, "trace"),
      analysis,
      flags: ["-O3"],
      pipeline
    }));
    await command([process.execPath, driver, cfg, "c", "-c", source, "-o", join(dir, "loop.o")]);
    return analysis;
  }
  const control = await compile("control"),
        candidate = await compile("candidate", "function(mem2reg,instcombine)");
  const pool = new SharedAnalysis(root, root, llvmAnalysis);
  await writeFile(join(inputs, "2-cpu.profile.json"), JSON.stringify({
    metric: "cpu-samples",
    source: ["workload"],
    rows: [{image: "b", symbol: "kernel", value: 2}, {image: "a", symbol: "kernel", value: 7}]
  }));
  await pool.initialize(["notes.opt.yaml", "build.s", "cpu.profile.json"]);
  assert.equal(pool.profileInfo()[0].samples, 9);
  assert.deepEqual(pool.profileRows("input-2", "kernel").items.map(r => r.image), ["a", "b"]);
  await pool.register(
      "001.1",
      {analysis: {control, candidate}, ratio: 1.1, candidate: 110, baseline: 100, bundle: root});
  const [unit] = await llvmAnalysis.units(candidate, root);
  assert.equal((await pool.lookup("kernel")).total, 4);
  const view = await pool.analyze("001.1", unit.id, "kernel");
  assert.equal(view.comparison.build, "001.1.control");
  assert.ok(
      view.controlFunction!.decisions.items.some(r => r.pass === "inline" && r.name === "Inlined"));
  assert.ok(view.function!.metrics.instructions > 0 && view.function!.opcodes.total > 0);
  assert.equal(
      view.changes.items[0].metrics.instructions,
      view.function!.metrics.instructions - view.controlFunction!.metrics.instructions);
  assert.deepEqual(view.relatedInputs, ["input-0", "input-1"]);
  assert.equal((await pool.lookup("kernel")).total, 4);
  pool.validate([view.id, "input-0"]);
  const feedback = {
    report: view.id,
    symbol: "kernel",
    feature: "live vector values",
    prediction: "lower register pressure"
  };
  await pool.checkFeedback(feedback);
  const followed = await pool.follow("001.1.control", feedback);
  assert.equal(followed.observed?.instructions, view.controlFunction!.metrics.instructions);
  assert.ok(followed.report);
  await assert.rejects(pool.view(view.id, "kernel", 0, {compareTo: view.id}), /distinct/);
  const related = await pool.view(view.id, "kernel", 0, {compareTo: followed.report});
  assert.equal(related.joint?.reference?.report, followed.report);
  assert.equal(
      related.joint?.functionMetrics.delta.instructions,
      view.changes.items[0].metrics.instructions);
  assert.equal(related.joint?.current.profiles.length, 0);
  await assert.rejects(
      pool.view(view.id, "kernel", 0, {compareTo: "input-0"}), /uniquely matching/);
  await assert.rejects(pool.checkFeedback({...feedback, symbol: "absent"}), /missing/);
  assert.throws(() => pool.validate(["invented"]));
  assert.equal((await pool.analyze("001.1", unit.id)).id, view.id);
  assert.ok((await readFile(join(root, view.path), "utf8")).includes("optimized.bc"));
  const [controlUnit] = await llvmAnalysis.units(control, root);
  await cp(join(control, controlUnit.id), join(control, "unit-duplicate"), {recursive: true});
  await pool.register(
      "002.1", {analysis: {control, candidate}, ratio: 1, candidate: 1, baseline: 1, bundle: root});
  await assert.rejects(pool.projectReport("002.1.control", "loop.c"), /found 2/);
  const ambiguous = await pool.analyze("002.1", unit.id);
  assert.equal(ambiguous.comparison, undefined);
  await assert.rejects(
      pool.view(view.id, "kernel", 0, {compareTo: followed.report}), /uniquely matching/);
  assert.ok(ambiguous.issues.some((v: string) => v.includes("unique paired")));
  assert.deepEqual(
      deltas(
          [{symbol: "f", metrics: {spills: 1}, decisions: [], machine: [], opcodes: {}}],
          [{symbol: "f", metrics: {stackBytes: 8}, decisions: [], machine: [], opcodes: {}}])[0]
          .metrics,
      {});
});

test("discover functions by build and objective while retaining ambiguous name matches", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "compiler-functions-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const pool = new SharedAnalysis(root, root, {
    units: async () => ["first", "second"].map(
        id => ({id, source: "{project}/" + id + ".c", target: "host", cpu: "", features: []})),
    symbols: async (_dir, unit) => new Set(["local", unit.id]),
    collect: async () => ({functions: [], artifacts: [], issues: []})
  });
  await pool.initialize([]);
  const m = {baseline: 1, candidate: 1, ratio: 1, bundle: root, analysis: {control: root}};
  await pool.register("baseline", m);
  await pool.register("001.1", m);
  const rows = [
    {image: "lib", symbol: "external", value: 99}, {image: "app", symbol: "second", value: 8},
    {image: "a.o", symbol: "local", value: 3}, {image: "b.o", symbol: "local", value: 2}
  ];
  await pool.registerProfile("baseline", {metric: "cpu-samples", source: ["bench"], rows});
  await pool.registerProfile("001.1", {metric: "text-symbol-bytes", source: ["app"], rows: [rows[2]]});
  const ranked = await pool.queryFunctions({});
  assert.equal(ranked.profile?.samples, 112);
  assert.deepEqual(ranked.items.map(r => r.symbol), ["second", "local", "local", "first"]);
  const filtered = await pool.queryFunctions({file: "first.c", symbol: "local", limit: 1, offset: 1});
  assert.equal(filtered.total, 2);
  assert.equal(filtered.items[0].image, "b.o");
  assert.deepEqual(filtered.items[0].matchingUnits.map(u => u.file), ["first.c", "second.c"]);
  assert.equal(
      (await pool.queryFunctions({profile: "001.1-profile"})).profile?.metric, "text-symbol-bytes");
  await assert.rejects(
      pool.queryFunctions({build: "001.1", profile: "baseline-profile"}), /different measured build/);
  await pool.register("002.1", m);
  const unranked = await pool.queryFunctions({build: "002.1"});
  assert.equal(unranked.profile, undefined);
  assert.deepEqual(unranked.items.map(r => r.value), [undefined, undefined, undefined]);
});
