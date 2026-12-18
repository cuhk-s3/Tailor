import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";

const cli = fileURLToPath(new URL("../../evaluation/main.ts", import.meta.url));

test("standalone evaluation checks only the published pair and preserves delivery", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "evaluation-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const bundle = join(root, "outputs/run"), work = join(root, ".runs/run");
  const validation = join(work, "validation-final"), project = join(root, "example");
  const inputs = join(root, "inputs"), list = join(root, "binaries.json");
  for (const dir of [bundle, join(validation, "bundle"), project, inputs, join(work, "analysis")])
    await mkdir(dir, {recursive: true});
  const save = (path: string, value: unknown) => writeFile(path, JSON.stringify(value));
  const result = {validation: "passed", candidate: "001", baseline: 100, measured: 90, ratio: 0.9};
  await save(join(bundle, "result.json"), result);
  for (const dir of [bundle, join(validation, "bundle")]) {
    await save(join(dir, "config.json"), {project, compiler: {}});
    await writeFile(join(dir, "compiler.diff"), "edit");
  }
  await save(join(validation, "measurement.json"), {baseline: 100, candidate: 90, ratio: 0.9});
  await save(join(work, "analysis/index.json"), {
    builds: [{
      id: "validation",
      paired: "validation.control",
      directory: "validation-final/candidate/compile/analysis"
    }]
  });
  const filter = async (variant: string, command: string) => {
    const build = join(validation, variant, "compile/build");
    await mkdir(build, {recursive: true});
    await writeFile(
        join(build, "my filter"),
        "#!/bin/sh\ntest \"$1\" = \"fixed arg\" || exit 2\n" + command + "\n", {mode: 0o755});
  };
  await filter("control", "cat");
  await filter("candidate", "cat");
  await save(list, {example: [["other"], ["my filter", "fixed arg"]]});
  await writeFile(join(inputs, "one"), "one");
  await writeFile(join(inputs, "two"), "two");
  const run = (name: string) => promisify(execFile)(
      process.execPath,
      [cli, bundle, "--binaries", list, "--inputs", inputs, "--output", join(root, name)]);
  const report = async (name: string) =>
      JSON.parse(await readFile(join(root, name, "correctness.json"), "utf8"));
  const original = async () =>
      Promise.all((await readdir(bundle)).map(f => readFile(join(bundle, f), "utf8")));
  const before = await original();
  await run("pass");
  const passed = await report("pass");
  assert.equal(passed.budgetSeconds, 600);
  assert.equal(passed.status, "passed");
  assert.equal(passed.candidate, "001");
  assert.equal(passed.checks.length, 1);
  assert.equal(passed.checks[0].cases, 2);
  await filter("candidate", "tr o O");
  await assert.rejects(run("failure"), {code: 1});
  const failed = await report("failure");
  assert.equal(failed.status, "failed");
  assert.equal(failed.checks[0].inputFile, join(inputs, "one"));
  assert.equal(await readFile(join(root, "failure/1/input.bin"), "utf8"), "one");
  await filter("candidate", "cat");
  await writeFile(join(validation, "bundle/compiler.diff"), "wrong session");
  await assert.rejects(run("wrong"), {code: 2, stderr: /compiler.diff/});
  assert.deepEqual(await original(), before);
  await save(join(bundle, "result.json"), {...result, candidate: null});
  await assert.rejects(run("baseline"), {code: 2, stderr: /delivered candidate/});
});
