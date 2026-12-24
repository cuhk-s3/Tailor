import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";

const cli = fileURLToPath(new URL("../../eval/main.ts", import.meta.url));

test("standalone evaluation checks only the published pair and preserves delivery", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "evaluation-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const bundle = join(root, "outputs/run"), work = join(root, ".runs/run");
  const validation = join(work, "validation-final"), project = join(root, "example");
  const inputs = join(root, "inputs");
  for (const dir of [bundle, join(validation, "bundle"), project, inputs, join(work, "analysis")])
    await mkdir(dir, {recursive: true});
  const save = (path: string, value: unknown) => writeFile(path, JSON.stringify(value));
  const result = {validation: "passed", candidate: "001", baseline: 100, measured: 90, ratio: 0.9};
  const command = ["my filter", "fixed arg"];
  const application = {directory: "validation-final", command};
  await save(join(bundle, "result.json"), {...result, application});
  for (const dir of [bundle, join(validation, "bundle")]) {
    await save(join(dir, "config.json"), {project, compiler: {}, recipe: {application: command}});
    await writeFile(join(dir, "compiler.diff"), "edit");
  }
  await save(join(validation, "measurement.json"), {baseline: 100, candidate: 90, ratio: 0.9});
  const filter = async (variant: string, command: string) => {
    const build = join(validation, variant, "compile/build");
    await mkdir(build, {recursive: true});
    await writeFile(
        join(build, "my filter"),
        "#!/bin/sh\ntest \"$1\" = \"fixed arg\" || exit 2\n" + command + "\n", {mode: 0o755});
  };
  await filter("control", "cat");
  await filter("candidate", "cat");
  await writeFile(join(inputs, "one"), "one");
  await writeFile(join(inputs, "two"), "two");
  const run = (name: string, ...extra: string[]) => promisify(execFile)(
      process.execPath, [cli, bundle, "--inputs", inputs, "--output", join(root, name), ...extra]);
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
  assert.deepEqual(passed.checks[0].command, command);
  await assert.rejects(run("override", "--", "other"), {code: 2, stderr: /already bound/});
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
  await save(
      join(bundle, "result.json"), {...result, application: {...application, command: ["other"]}});
  await assert.rejects(run("unmatched"), {code: 2, stderr: /frozen recipe/});

  await save(join(bundle, "result.json"), result);
  for (const dir of [bundle, join(validation, "bundle")])
    await save(join(dir, "config.json"), {project, compiler: {}, recipe: {}});
  await writeFile(join(validation, "bundle/compiler.diff"), "edit");
  await assert.rejects(run("missing"), {code: 2, stderr: /No application bound/});
  await save(join(work, "analysis/index.json"), {
    builds: [{
      id: "validation",
      paired: "validation.control",
      directory: "validation-final/candidate/compile/analysis"
    }]
  });
  await run("unbound", "--", ...command);
  assert.equal((await report("unbound")).status, "passed");
  await save(join(bundle, "result.json"), {...result, candidate: null});
  await assert.rejects(run("baseline"), {code: 2, stderr: /delivered candidate/});
});

test("performance evaluation measures the winning sample independently of search", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "performance-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const bundle = join(root, "outputs/run"), work = join(root, ".runs/run");
  const selection = {build: "003.2", directory: "trials/003/attempt-demo/sample-2"};
  const sample = join(work, selection.directory);
  const save = (path: string, value: unknown) => writeFile(path, JSON.stringify(value));
  const application = ["filter"];
  const recipe = {application, benchmark: ["sh", "-ec", "echo run >> \"{build}/count\""]};
  for (const dir of [bundle, join(sample, "bundle")]) {
    await mkdir(dir, {recursive: true});
    await save(
        join(dir, "config.json"), {project: root, objective: "performance", compiler: {}, recipe});
    await writeFile(join(dir, "compiler.diff"), "patch");
  }
  for (const name of ["candidate", "control"]) {
    const dir = join(sample, name, "compile/build");
    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, "filter"), "#!/bin/sh\ncat\n", {mode: 0o755});
  }
  await mkdir(join(work, "analysis"));
  await save(join(work, "analysis/index.json"), {
    builds: [{
      id: selection.build,
      paired: "003.2.control",
      directory: selection.directory + "/candidate/compile/analysis"
    }]
  });
  const result = {
    objective: "performance",
    candidate: "003",
    selection,
    baseline: 100,
    measured: 74,
    ratio: 0.74,
    application: {directory: selection.directory, command: application}
  };
  await save(join(bundle, "result.json"), result);
  await save(join(sample, "measurement.json"), {baseline: 100, candidate: 74, ratio: 0.74});
  const heldout = join(root, "heldout.json");
  await save(heldout, ["sh", "-ec", "test ! -e \"{build}/count\""]);
  const run = (name: string, ...args: string[]) =>
      promisify(execFile)(process.execPath, [cli, bundle, "--output", join(root, name), ...args]);
  await run("repeat", "--performance", "--heldout", heldout);
  const report = JSON.parse(await readFile(join(root, "repeat/performance.json"), "utf8"));
  assert.deepEqual(report.selection, selection);
  for (const split of [report.search, report.heldout]) {
    assert.equal(split.samples.control.length, 5);
    assert.equal(split.samples.candidate.length, 5);
    assert.equal(split.ratio, split.measured / split.baseline);
  }
  assert.equal(
      report.full.ratio,
      (report.search.measured + report.heldout.measured) /
          (report.search.baseline + report.heldout.baseline));
  assert.deepEqual(JSON.parse(await readFile(join(bundle, "result.json"), "utf8")), result);
  for (const name of ["candidate", "control"])
    assert.deepEqual(await readdir(join(sample, name, "compile/build")), ["filter"]);
  const inputs = join(root, "inputs");
  await mkdir(inputs);
  await writeFile(join(inputs, "one"), "a");
  await writeFile(join(inputs, "two"), "b");
  await run("diff", "--inputs", inputs);
  await save(join(bundle, "result.json"), {...result, selection: {...selection, build: "003.1"}});
  await assert.rejects(run("wrong", "--performance"), {code: 2, stderr: /Invalid selected sample/});
});
