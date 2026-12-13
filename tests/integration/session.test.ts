import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openLLVM} from "../../agent/compiler/llvm/backend.ts";
import {Session} from "../../agent/session.ts";
import {command} from "../../agent/compiler/llvm/process.ts";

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
          await openLLVM());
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
