import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import test from "node:test";

import {builds} from "../../eval/benchmarks/cpp/build.ts";
import {fixedRecipe, heldoutRecipe} from "../../eval/benchmarks/cpp/index.ts";
import {systemPrompt, taskPrompt} from "../../agent/prompt.ts";

const manifest = JSON.parse(readFileSync("eval/benchmarks/cpp/workloads.json", "utf8"));
const project = (name: string) => resolve("third_party/bench/cpp", name);

test("native performance recipes cover all declared projects with fixed disjoint splits", () => {
  assert.equal(Object.keys(builds).length, 20);
  assert.deepEqual(Object.keys(builds).sort(), Object.keys(manifest.projects).sort());
  for (const name of Object.keys(builds)) {
    const job = manifest.projects[name];
    const {search, heldout} = manifest.suites[job.suite];
    assert.ok(search.length && heldout.length);
    assert.equal(new Set([...search, ...heldout]).size, search.length + heldout.length);
    assert.equal(job.command.split(" ")[0], builds[name].binary.split("/").at(-1));
    assert.ok(Number.isInteger(job.repeat) && job.repeat > 0);
  }
  assert.deepEqual(
      manifest.suites.silesia.search, ["dickens", "mr", "ooffice", "osdb", "sao", "webster"]);
});

test("the fixed recipe exposes only search cases and binds the offline evaluation", async () => {
  assert.equal(await fixedRecipe(resolve("elsewhere/zlib")), undefined);
  assert.equal(await heldoutRecipe({build: [], tests: []}), undefined);
  const recipe = (await fixedRecipe(project("box2d")))!;
  assert.deepEqual(await fixedRecipe(project("box2d")), recipe);
  assert.equal(recipe.workload!.search.length, 7);
  const prompt = systemPrompt(recipe.workload) +
      taskPrompt(project("box2d"), "performance", 50, undefined, undefined, recipe.workload);
  assert.match(prompt, /Baseline ready/);
  assert.doesNotMatch(prompt, /establish the baseline/i);
  assert.match(recipe.benchmark![2], /-b=joint_grid/);
  const evaluation = (await heldoutRecipe(recipe))!;
  assert.equal(evaluation.cases.length, 8);
  for (const id of evaluation.cases) {
    assert.ok(!recipe.benchmark![2].includes("-b=" + id));
    assert.ok(evaluation.benchmark[2].includes("-b=" + id));
  }
  await assert.rejects(heldoutRecipe({...recipe, benchmark: ["true"]}), /differs/);
  await assert.rejects(
      heldoutRecipe({...recipe, workload: {...recipe.workload!, version: 0}}), /differs/);
});
