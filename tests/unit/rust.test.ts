import assert from "node:assert/strict";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";

import {command} from "../../agent/compiler/llvm/process.ts";
import {llvmAnalysis} from "../../agent/compiler/llvm/remarks.ts";
import {rustFlags} from "../../agent/compiler/llvm/rust.ts";

test(
    "Rust forwards LLVM arguments to the selected crate root",
    {skip: process.platform !== "linux" || process.arch !== "x64"}, async t => {
      const work = await mkdtemp(join(tmpdir(), "tailor-rust-driver-"));
      t.after(() => rm(work, {recursive: true, force: true}));
      const configFile = join(work, "driver.json"), trace = join(work, "invocations.jsonl");
      const root = join(work, "lib.rs"), other = join(work, "main.rs");
      for (const source of [root, other]) await writeFile(source, "");
      await mkdir(join(work, "analysis"));
      await writeFile(configFile, JSON.stringify({
        rustc: "/bin/true",
        library: "",
        analysis: join(work, "analysis"),
        trace,
        project: work,
        defaults: ["-Copt-level=z"],
        flags: ["-mllvm", "--inline-threshold=5"],
        fileFlags: {[root]: ["-mllvm", "--inline-threshold=10"]},
        filePipelines: {[root]: "globaldce"}
      }));
      const driver = fileURLToPath(new URL("../../agent/compiler/llvm/rust.ts", import.meta.url));
      for (const source of [root, other])
        await command(
            [process.execPath, driver, configFile, "--crate-name", "test_crate", "--emit=link", source]);
      const [local, global] =
          (await readFile(trace, "utf8")).trim().split("\n").map(line => JSON.parse(line));
      assert.ok(local.argv.includes("-Cremark=all"));
      const recordDir = (argv: string[]) => argv.find(a => a.startsWith("-Zremark-dir="));
      assert.ok(recordDir(local.argv)?.startsWith("-Zremark-dir=" + join(work, "analysis", "unit-")));
      assert.notEqual(recordDir(local.argv), recordDir(global.argv));
      assert.equal(local.tunedFile, root);
      assert.deepEqual(local.argv.slice(-4), [
        "-Copt-level=z", "-Cllvm-args=--inline-threshold=10", "-Cno-prepopulate-passes",
        "-Cpasses=globaldce"
      ]);
      assert.deepEqual(global.argv.slice(-2), ["-Copt-level=z", "-Cllvm-args=--inline-threshold=5"]);
      assert.equal(global.tunedFile, undefined);
      assert.throws(() => rustFlags(["-Xclang", "-test"]));
    });

test("Rust unit evidence retains codegen units and stage-specific LLVM records", async t => {
  const work = await mkdtemp(join(tmpdir(), "tailor-rust-evidence-"));
  t.after(() => rm(work, {recursive: true, force: true}));
  const id = "unit-rust", dir = join(work, id);
  await mkdir(dir);
  await writeFile(
      join(dir, "unit.json"), JSON.stringify({source: join(work, "lib.rs"), target: "host"}));
  const stages = [
    ["crate-cgu.0.opt.opt.yaml", "first", "inline"], ["crate-cgu.1.lto.opt.yaml", "second", "globaldce"],
    ["crate-cgu.1.codegen.opt.yaml", "second", "isel"]
  ];
  for (const [name, symbol, pass] of stages)
    await writeFile(
        join(dir, name),
        "--- !Passed\nPass: " + pass + "\nName: Selected\nFunction: " + symbol + "\n...\n");
  const [unit] = await llvmAnalysis.units(work, work);
  assert.deepEqual(await llvmAnalysis.symbols!(work, unit), new Set(["first", "second"]));
  const report = await llvmAnalysis.collect(work, unit);
  assert.deepEqual(report.issues, []);
  const second = report.functions.find(f => f.symbol === "second")!;
  assert.deepEqual(second.decisions.map(d => d.pass), ["globaldce"]);
  assert.deepEqual(second.machine.map(d => d.pass), ["isel"]);
  for (const [name] of stages) assert.ok(report.artifacts.includes(join(id, name)));
});
