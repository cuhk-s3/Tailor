import assert from "node:assert/strict";
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test, {type TestContext} from "node:test";

import {checkCorrectness} from "../../evaluation/compare.ts";

async function filters(t: TestContext, control: string, candidate = control) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "filters-")));
  t.after(() => rm(directory, {recursive: true, force: true}));
  for (const [variant, source] of Object.entries({control, candidate})) {
    const build = join(directory, variant, "compile/build");
    await mkdir(build, {recursive: true});
    await writeFile(join(build, "filter"), "#!/bin/sh\n" + source + "\n", {mode: 0o755});
  }
  const comparison = {
    project: directory,
    validation: directory,
    command: ["filter"],
    output: join(directory, "correctness")
  };
  const run = (ms: number, signal?: AbortSignal) => checkCorrectness(comparison, ms, signal);
  const evidence = (file: string) => readFile(join(directory, "correctness", file));
  return {run, evidence, comparison};
}

test("the deadline ends a sequence of equal binary stdin comparisons", async t => {
  const {run} = await filters(t, "cat");
  const result = await run(1000);
  assert.equal(result.status, "passed", result.reason);
  assert.ok(result.cases > 1);
});

test("different non-UTF8 bytes survive confirmation and replay", async t => {
  const {run, evidence} = await filters(t, "printf '\\376'; cat", "printf '\\377'; cat");
  const result = await run(5000);
  assert.equal(result.status, "failed", result.reason);
  assert.equal(result.cases, 1);
  const input = await evidence("input.bin");
  assert.ok(input.length > 0);
  for (const [file, byte] of [["control.stdout", 254], ["candidate.stdout", 255]] as const)
    assert.deepEqual(await evidence(file), Buffer.concat([Buffer.from([byte]), input]));
  await run(5000);
  assert.deepEqual(await evidence("input.bin"), input);
});

test("exit differences fail even for identical bytes", async t => {
  const {run} = await filters(t, "cat", "cat; exit 9");
  const result = await run(5000);
  assert.equal(result.status, "failed", result.reason);
  assert.equal(result.controlExit, 0);
  assert.equal(result.candidateExit, 9);
});

test("unusable control results cannot pass", async t => {
  for (const [program, reason] of [["exit 2", /rejected/], ["echo constant", /distinct/], [
         "if test -f \"$HOME/seen\"; then echo again; fi; touch \"$HOME/seen\"; cat", /Unstable/
       ]] as const) {
    const {run} = await filters(t, program);
    const result = await run(1000);
    assert.equal(result.status, "inconclusive");
    assert.match(result.reason!, reason);
  }
});

test("external cancellation interrupts a pending comparison", async t => {
  const {run} = await filters(t, "sleep 10");
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  await assert.rejects(run(5000, stop.signal), {name: "AbortError"});
});

test("a fixed input set is replayed exactly once and records the failing file", async t => {
  const {comparison, evidence} = await filters(t, "cat", "tr a A");
  const inputs = ["one", "two"].map(name => join(comparison.project, name));
  await writeFile(inputs[0], "hello");
  await writeFile(inputs[1], "world");
  const pass = await checkCorrectness({...comparison, inputs}, 5000);
  assert.equal(pass.status, "passed", pass.reason);
  assert.equal(pass.cases, 2);
  await writeFile(inputs[1], "test data");
  const fail = await checkCorrectness({...comparison, inputs}, 5000);
  assert.equal(fail.status, "failed", fail.reason);
  assert.equal(fail.inputFile, inputs[1]);
  assert.equal((await evidence("input.bin")).toString(), "test data");
});
