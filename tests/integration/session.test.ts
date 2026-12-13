import test, {after} from "node:test";
import {compilerFixture} from "../llvm-fixture.ts";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";

import {Session} from "../../agent/session.ts";
import {command} from "../../agent/compiler/llvm/process.ts";
import {analyze} from "../../agent/compiler/llvm/diagnostics.ts";
import {compilerTools} from "../../agent/tools/index.ts";

const fixture = await compilerFixture();
after(() => rm(fixture.root, {recursive: true, force: true}));

test(
    "session evaluates pass pipelines, enforces budget, and publishes a replayable compiler",
    async t => {
      const dir = await mkdtemp(join(tmpdir(), "compiler-session-"));
      t.after(() => rm(dir, {recursive: true, force: true}));
      const project = join(dir, "project");
      await mkdir(project);
      await writeFile(join(project, "main.c"), "int main(void){return 0;}\n");
      const s = await Session.create(
          {
            project,
            work: join(dir, "work"),
            output: join(dir, "out"),
            objective: "code-size",
            limit: 2,
            context: []
          },
          fixture.backend);
      function run(pipeline: string) {
        return s.experiment("tune_pass_order", {rationale: pipeline}, async (parent, sample) => {
          await sample({...parent, pipeline});
        });
      }
      await assert.rejects(run("globaldce"), /baseline/);
      const recipe = {
        build: [["{compiler}", "{project}/main.c", "-o", "{build}/app"]],
        tests: [["{build}/app"]],
        artifact: "{build}/app"
      };
      assert.ok((await s.establish(recipe)).baseline > 0);
      await assert.rejects(s.establish(recipe));
      assert.equal((await run("nonexistent-pass")).trial.status, "failed");
      const trial = (await run("function(mem2reg,instcombine),globaldce")).trial;
      assert.equal(trial.status, "completed", trial.error);
      assert.equal(s.remaining, 0);
      await assert.rejects(run("globaldce"), /budget/);
      const specialized = trial.best!.bundle;
      await command(
          [process.execPath, join(specialized, "run.ts"), "--work-dir", join(dir, "specialized")]);
      await command([join(dir, "specialized/build/app")]);
      await s.finish();
      const result = JSON.parse(await readFile(join(s.options.output, "result.json"), "utf8"));
      assert.equal(result.validation, "passed");
      assert.ok(result.ratio <= 1);
      await command(
          [process.execPath, join(s.options.output, "run.ts"), "--work-dir", join(dir, "replay")]);
      await command([join(dir, "replay/build/app")]);
    });

test("a source patch competes with the unmodified compiler at its pinned commit", async t => {
  const project = await mkdtemp(join(tmpdir(), "compiler-pinned-"));
  t.after(() => rm(project, {recursive: true, force: true}));
  const backend = fixture.backend;
  const revision = (await command(["git", "-C", fixture.source, "rev-parse", "HEAD"])).out.trim();
  assert.equal(backend.compiler.revision, revision);
  assert.equal(backend.compiler.version, "fixture clang baseline");
  assert.equal(
      (await command(["git", "-C", backend.compiler.snapshot!, "rev-parse", "HEAD"])).out.trim(),
      revision);
  await writeFile(join(project, "app.c"), `
#ifndef FIXTURE_POLICY
#error missing source-built compiler
#endif
#if FIXTURE_POLICY == 0
void padding(void) { ${"__asm__(\"nop\");".repeat(256)} }
#endif
int main(void) { return 0; }`);
  const s = await Session.create(
      {
        project,
        work: join(project, "work"),
        output: join(project, "out"),
        objective: "code-size",
        limit: 1,
        context: []
      },
      backend);
  await s.establish({
    build: [["{compiler}", "app.c", "-o", "{build}/app"]],
    tests: [["{build}/app"]],
    artifact: "{build}/app"
  });
  const path = "llvm/lib/Analysis/InlineCost.cpp";
  const diff = `--- a/${path}
+++ b/${path}
@@ -10,3 +10,3 @@
   std::vector<char *> args(argv, argv + argc);
-  args.push_back((char *)"-DFIXTURE_POLICY=0");
+  args.push_back((char *)"-DFIXTURE_POLICY=1");
   args.push_back(nullptr);
`;
  const change = compilerTools(s).find(t => t.name === "change_heuristic")!;
  const submit = (diff: string) => change.execute(
      "edit", {
        rationale: "Exercise the source build",
        heuristic: "inlining",
        invariant: "Preserve program output",
        diff
      } as never,
      undefined, undefined, {} as never);
  const badHeader = diff.replace("@@ -10,3 +10,3 @@", "@@ -1,4 +1,4 @@");
  await assert.rejects(
      submit(badHeader.replace("FIXTURE_POLICY=0", "STALE_CONTEXT")), /Retry the same change/);
  assert.equal(s.remaining, 1);
  assert.deepEqual(s.status().trials, []);
  await submit(badHeader);
  const [trial] = s.status().trials;
  assert.equal(trial.id, "001");
  assert.equal(trial.status, "completed", trial.error);
  if (process.platform === "linux") {
    const log = await readFile(join(dirname(trial.best!.bundle), "llvm-build.log"), "utf8");
    assert.match(log, /Building CXX object .*InlineCost.cpp/);
    assert.doesNotMatch(log, /Untouched.cpp/);
  }
  for (const [build, directory] of [
           ["001.1", trial.best!.analysis!.candidate!],
           ["001.1.control", trial.best!.analysis!.control]]) {
    const [unit] = await backend.analysis!.units(directory, project);
    const report = await s.analysis.analyze(build, unit.id);
    const bin = build === "001.1" ?
        dirname(await realpath(join(dirname(directory), "llvm-build/bin/clang"))) :
        dirname(backend.compiler.executable);
    for (const [view, tool] of [["instruction-cost", "opt"], ["mir-after-greedy", "llc"]] as const) {
      const detail = await analyze(s, {report: report.id, view});
      assert.equal(detail.tool, join(bin, tool));
      assert.match(
          await readFile(join(s.options.work, detail.path), "utf8"),
          view === "instruction-cost" ? /cost of/ : /body:/);
    }
  }
  assert.equal(s.remaining, 0);
  assert.equal((await s.finish()).candidate, trial.id);
  await command(
      [process.execPath, join(s.options.output, "run.ts"), "--work-dir", join(project, "replay")]);
  await command([join(project, "replay/build/app")]);
  if (process.platform === "linux") {
    const log = await readFile(join(project, "replay/llvm-build.log"), "utf8");
    assert.match(log, /Building CXX object .*InlineCost.cpp/);
    assert.doesNotMatch(log, /Untouched.cpp/);
  }
});
