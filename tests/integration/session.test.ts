import test, {after} from "node:test";
import {compilerFixture} from "../llvm-fixture.ts";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile} from "node:fs/promises";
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
      const beforeBaseline = performance.now();
      assert.ok((await s.establish(recipe)).baseline > 0);
      const sizes = s.analysis.profileRows("baseline-profile", "main");
      if (process.platform === "linux") assert.ok(sizes.items[0].value > 0);
      assert.equal(s.analysis.profileInfo()[0].metric, "text-symbol-bytes");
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
      const explorationSeconds = (performance.now() - beforeBaseline) / 1000;
      await s.finish();
      const result = JSON.parse(await readFile(join(s.options.output, "result.json"), "utf8"));
      assert.equal(result.validation, "passed");
      assert.ok(Number.isFinite(result.elapsedSeconds) && result.elapsedSeconds >= explorationSeconds);
      assert.ok(result.ratio <= 1);
      await command(
          [process.execPath, join(s.options.output, "run.ts"), "--work-dir", join(dir, "replay")]);
      await command([join(dir, "replay/build/app")]);
    });

test("file tuning follows measured source paths through search, inheritance and replay", async t => {
  const dir = await mkdtemp(join(tmpdir(), "compiler-file-tuning-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const project = join(dir, "project"), output = join(dir, "out");
  for (const sub of ["decoder", "other"]) await mkdir(join(project, sub), {recursive: true});
  await writeFile(join(project, "decoder/unit.c"), [
    "#if defined(LOCAL) && (defined(GLOBAL) || !defined(__OPTIMIZE__))",
    "#error \"file options must override the global assignment and recipe -O0\"", "#endif",
    "#ifndef LOCAL", `void padding(void) { ${"__asm__(\"nop\");".repeat(512)} }`, "#endif",
    "#ifdef OTHER", "#error wrong file for the second dimension", "#endif", "#ifndef EXTRA",
    `void extra(void) { ${"__asm__(\"nop\");".repeat(128)} }`, "#endif",
    "int decoder(void) { return 7; }"
  ].join("\n"));
  await writeFile(join(project, "other/unit.c"), [
    "#if defined(LOCAL) || defined(EXTRA) || defined(__OPTIMIZE__)",
    "#error \"settings leaked or recipe -O0 was overridden\"", "#endif",
    "int decoder(void); int main(void) { return decoder() != 7; }"
  ].join("\n"));
  const s = await Session.create(
      {project, output, work: join(dir, "work"), objective: "code-size", limit: 3, context: []},
      fixture.backend);
  await s.establish({
    build: [["{compiler}", "-O0", "decoder/unit.c", "other/unit.c", "-o", "{build}/app"]],
    tests: [["{build}/app"]],
    artifact: "{build}/app"
  });
  const tool = compilerTools(s).find(t => t.name === "tune_parameters")!;
  const call = (files: string[]|undefined, request: object, parent?: string) => tool.execute(
      "trial", {files, parent, rationale: "Test scoped options", request} as never, undefined, undefined,
      {} as never);
  const manual = {mode: "manual", settings: [{name: "driver:argv", value: ["-DLOCAL", "-O2"]}]};
  await assert.rejects(call(["unit.c"], manual), /captured in the baseline/);
  await call(undefined, {mode: "manual", settings: [{name: "driver:argv", value: ["-DGLOBAL", "-O0"]}]});
  await call(["{project}/decoder/unit.c"], manual, "001");
  const profiler = compilerTools(s).find(t => t.name === "collect_profile")!;
  const collect = (build: string) =>
      profiler.execute("profile", {build}, undefined, undefined, {} as never);
  await assert.rejects(collect("unknown"), /Unknown measured build/);
  await collect("002.1");
  await collect("002.1.control");
  await collect("002.1");
  assert.equal(s.remaining, 1);
  const candidate = "002.1-profile", control = "002.1.control-profile";
  if (process.platform === "linux") {
    assert.ok(s.analysis.profileRows(control, "padding").total);
    assert.equal(s.analysis.profileRows(candidate, "padding").total, 0);
  }
  s.analysis.validate([candidate, control, "002.1-2-profile"]);
  const decoder = {
    name: "frontend:argv",
    values: Array.from({length: 3}, (_, i) => ["-D", "EXTRA=" + i])
  };
  const other = {
    name: "frontend:argv",
    files: ["other/unit.c"],
    values: Array.from({length: 5}, (_, i) => ["-D", "OTHER=" + i])
  };
  const search = {mode: "automatic", tuner: "grid", budget: 15};
  await assert.rejects(
      call(
          ["decoder/unit.c"],
          {...search, space: [decoder, {...other, files: ["other/unit.c", "{project}/decoder/unit.c"]}]},
          "002"),
      /Repeated tuning parameter.*decoder\/unit.c/);
  assert.equal(s.remaining, 1);
  await call(["decoder/unit.c"], {...search, space: [decoder, other]}, "002");
  assert.deepEqual(
      s.status().trials.map(t => [t.status, t.samples]),
      [["completed", 1], ["completed", 1], ["completed", 15]]);
  const attempt = dirname(dirname(s.status().trials[2].best!.bundle));
  const pairs = new Set<string>();
  for (let n = 1; n <= 15; n++) {
    const {plan} =
        JSON.parse(await readFile(join(attempt, "sample-" + n, "bundle/config.json"), "utf8"));
    const local = plan.fileParameters;
    pairs.add([
      local["decoder/unit.c"]["frontend:argv"].at(-1), local["other/unit.c"]["frontend:argv"].at(-1)
    ].join("/"));
  }
  assert.deepEqual(
      pairs, new Set(decoder.values.flatMap(a => other.values.map(b => a[1] + "/" + b[1]))));
  assert.equal((await s.finish()).candidate, "003");
  const profile = JSON.parse(await readFile(join(s.options.work, "002.1.profile.json"), "utf8"));
  assert.equal(profile.build, "002.1");
  assert.match(await readFile(join(output, "shared-context.md"), "utf8"), /002.1.control-profile/);
  const replay = join(dir, "replay");
  await command([process.execPath, join(output, "run.ts"), "--work-dir", replay]);
  await command([join(replay, "build/app")]);
});

test("pass orders select individual native jobs and replay their file overrides", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "compiler-pass-target-")));
  t.after(() => rm(root, {recursive: true, force: true}));
  const project = join(root, "project");
  for (const sub of ["hot", "cold"]) await mkdir(join(project, sub), {recursive: true});
  await writeFile(join(project, "hot/unit.c"), "int twice(int x) { return x+x; }");
  await writeFile(
      join(project, "cold/unit.c"), "int twice(int); int main(void) { return twice(2)!=4; }");
  const s = await Session.create(
      {
        project,
        work: join(root, "work"),
        output: join(root, "out"),
        objective: "code-size",
        limit: 2,
        context: []
      },
      fixture.backend);
  await s.establish({
    build: [["{compiler}", "hot/unit.c", "cold/unit.c", "-o", "{build}/app"]],
    tests: [["{build}/app"]],
    artifact: "{build}/app"
  });
  const tool = compilerTools(s).find(t => t.name === "tune_pass_order")!;
  const call = (request: object, parent?: string) => tool.execute(
      "order", {parent, rationale: "Measure the selected pipeline", request} as never, undefined,
      undefined, {} as never);
  const order = [{scope: "function", passes: ["sroa"]}];
  await assert.rejects(
      call({mode: "manual", target: {scope: "file", files: ["unit.c"]}, order}), /baseline/);
  await call({mode: "manual", target: {scope: "project"}, order});
  await call(
      {
        mode: "manual",
        target: {scope: "file", files: ["{project}/hot/unit.c"]},
        order: [{scope: "function", passes: ["instcombine"]}]
      },
      "001");
  const trial = s.status().trials[1];
  assert.equal(trial.status, "completed", trial.error);
  const replay = join(root, "replay");
  await command([process.execPath, join(trial.best!.bundle, "run.ts"), "--work-dir", replay]);
  await command([join(replay, "build/app")]);
  const analysis = join(replay, "analysis");
  const seen = new Map<string, string>();
  for (const dir of await readdir(analysis)) {
    const unit = JSON.parse(await readFile(join(analysis, dir, "unit.json"), "utf8"));
    seen.set(unit.source, unit.pipeline);
  }
  assert.deepEqual(seen, new Map([
                     [join(project, "hot/unit.c"), "function(instcombine)"],
                     [join(project, "cold/unit.c"), "function(sroa)"]
                   ]));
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
  const result = await s.finish();
  assert.equal(result.candidate, trial.id);
  assert.equal(result.correctness.status, "unsupported");
  await command(
      [process.execPath, join(s.options.output, "run.ts"), "--work-dir", join(project, "replay")]);
  await command([join(project, "replay/build/app")]);
  if (process.platform === "linux") {
    const log = await readFile(join(project, "replay/llvm-build.log"), "utf8");
    assert.match(log, /Building CXX object .*InlineCost.cpp/);
    assert.doesNotMatch(log, /Untouched.cpp/);
  }
});

test("expose a hardcoded policy before searching a branch-local option", async t => {
  const project = await mkdtemp(join(tmpdir(), "compiler-expose-"));
  t.after(() => rm(project, {recursive: true, force: true}));
  await writeFile(join(project, "app.c"), `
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
      fixture.backend);
  await s.establish({
    build: [["{compiler}", "app.c", "-o", "{build}/app"]],
    tests: [["{build}/app"]],
    artifact: "{build}/app"
  });
  const tools = compilerTools(s);
  const call = async (name: string, args: object) => {
    const result = await tools.find(tool => tool.name === name)!.execute(
        "test", args as never, undefined, undefined, {} as never);
    return JSON.parse(result.content[0].type === "text" ? result.content[0].text : "");
  };
  const file = "llvm/lib/Analysis/InlineCost.cpp";
  const diff = `--- a/${file}
+++ b/${file}
@@ -10,3 +10,14 @@
   std::vector<char *> args(argv, argv + argc);
-  args.push_back((char *)"-DFIXTURE_POLICY=0");
+  bool enabled = false;
+  for (auto i = args.begin(); i != args.end(); ) {
+    if (!strcmp(*i, "--help-hidden")) {
+      puts("  --fixture-policy=<uint> - Fixture policy"); fflush(stdout);
+    }
+    if (!strcmp(*i, "-mllvm") && i + 1 != args.end() &&
+        !strncmp(i[1], "--fixture-policy=", 17)) {
+      enabled = strcmp(i[1] + 17, "0");
+      i = args.erase(i, i + 2);
+    } else ++i;
+  }
+  args.push_back((char *)(enabled ? "-DFIXTURE_POLICY=1" : "-DFIXTURE_POLICY=0"));
   args.push_back(nullptr);
`;
  const exposure = {
    rationale: "Expose the fixture policy",
    files: [file],
    options: [{name: "fixture-policy", defaultValue: 0}],
    diff
  };
  await assert.rejects(
      call("expose_parameters", {...exposure, files: ["llvm/lib/Analysis/Other.cpp"]}), /scope/);
  await assert.rejects(
      call("expose_parameters", {...exposure, options: [{name: "fixture-policy", defaultValue: 1}]}),
      /Explicit option defaults/);
  const {parent} = await call("expose_parameters", exposure);
  assert.equal(s.remaining, 1);
  assert.equal(s.status().best, undefined);
  const catalog = {query: "fixture-policy"};
  assert.equal((await call("compiler_capabilities", catalog)).total, 0);
  assert.equal((await call("compiler_capabilities", {...catalog, parent})).total, 1);
  const search = await call("tune_parameters", {
    parent,
    rationale: "Compare policy values",
    request: {
      mode: "automatic",
      tuner: "grid",
      space: [{name: "fixture-policy", files: ["app.c"], min: 0, max: 1, step: 1}]
    }
  });
  assert.equal(search.trial.status, "completed", search.trial.error);
  assert.equal(search.trial.samples, 2);
  assert.equal(search.trial.level, "tuning");
  assert.ok(search.trial.best.ratio < 1);
  const result = await s.finish();
  assert.equal(result.candidate, search.trial.id);
  assert.equal(result.exposures?.[0].id, parent);
  const config = JSON.parse(await readFile(join(s.options.output, "config.json"), "utf8"));
  assert.deepEqual(
      config.plan.fileParameters["app.c"]["fixture-policy"], ["-mllvm", "--fixture-policy=1"]);
  await command(
      [process.execPath, join(s.options.output, "run.ts"), "--work-dir", join(project, "replay")]);
  await command([join(project, "replay/build/app")]);
});

test("only the final improvement receives a separately timed comparison", async t => {
  const project = await realpath(await mkdtemp(join(tmpdir(), "compiler-filter-")));
  t.after(() => rm(project, {recursive: true, force: true}));
  await writeFile(join(project, "filter.c"), `
#include <stdio.h>
#ifndef CHANGE
#define CHANGE 0
#endif
#ifndef SMALL
void padding(void) { ${"__asm__(\"nop\");".repeat(256)} }
#endif
int main(void) {
  int c;
  while ((c = getchar()) != EOF) putchar(c ^ CHANGE);
  return 0;
}`);
  for (const change of [0, 1]) {
    let calls = 0;
    const started = performance.now();
    const s = await Session.create(
        {
          project,
          work: join(project, "work-" + change),
          output: join(project, "out-" + change),
          objective: "code-size",
          limit: 1,
          context: []
        },
        {
          ...fixture.backend,
          async checkCorrectness(setup, directory, budget, signal) {
            calls++;
            assert.equal(budget, 600_000);
            assert.deepEqual(setup.recipe.stdin, ["{build}/filter"]);
            return fixture.backend.checkCorrectness!(setup, directory, 1000, signal);
          }
        },
        started);
    const recipe = {
      build: [["{compiler}", "filter.c", "-o", "{build}/filter"]],
      tests: [["{build}/filter"]],
      artifact: "{build}/filter",
      stdin: ["{build}/filter"]
    };
    await assert.rejects(s.establish({...recipe, stdin: ["cat"]}), /stdin command/);
    await s.establish(recipe);
    recipe.stdin[0] = "ignored";
    const {trial} = await s.experiment(
        "tune_parameters", {rationale: "Remove padding"}, async (plan, sample) => {
          await sample({...plan, flags: [...plan.flags, "-DSMALL", "-DCHANGE=" + change]});
        });
    assert.ok(trial.best && trial.best.ratio < 1, trial.error);
    assert.equal(calls, 0);
    const result = await s.finish();
    assert.equal(calls, 1);
    const check = result.correctness;
    assert.equal(check.status, change ? "failed" : "passed");
    assert.ok("candidate" in check);
    assert.equal(check.candidate, trial.id);
    assert.equal(check.budgetSeconds, 600);
    assert.ok(check.elapsedSeconds > 0);
    assert.ok(result.elapsedSeconds + check.elapsedSeconds <= (performance.now() - started) / 1000);
    assert.equal(result.candidate, change ? null : trial.id);
    assert.equal(result.ratio, change ? 1 : trial.best.ratio);
    const report = join(s.options.work, check.directory, "correctness.json");
    assert.deepEqual(JSON.parse(await readFile(report, "utf8")), check);
    const config = JSON.parse(await readFile(join(s.options.output, "config.json"), "utf8"));
    assert.equal(config.plan.flags.includes("-DSMALL"), !change);
  }
});
