import test, {after} from "node:test";
import {compilerFixture} from "../llvm-fixture.ts";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";

import {Session} from "../../agent/session.ts";
import {command} from "../../agent/compiler/llvm/process.ts";
import {llvmBackend} from "../../agent/compiler/llvm/backend.ts";
import {analyze} from "../../agent/compiler/llvm/diagnostics.ts";
import {irDiff} from "../../agent/compiler/llvm/diff.ts";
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
      const skills = await s.inspect("skills", ".");
      assert.ok(Array.isArray(skills) && skills.includes("change_policy.md"));
      for (const file of skills)
        assert.equal(await s.inspect("skills", file), await readFile(join("skills", file), "utf8"));
      await assert.rejects(
          s.inspect("skills", "../docs/implementations/session.md"), /escapes area/);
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
      await s.updateContext("Repeated phrase. Repeated phrase.");
      await assert.rejects(s.updateContext("ambiguous", "Repeated phrase."), /one exact passage/);
      await assert.rejects(s.updateContext("missing", "not here"), /one exact passage/);
      await s.updateContext("## Entry\nReturns a value. [[evidence:baseline-profile]]");
      await s.updateContext("zero", "a value");
      await assert.rejects(s.updateContext("[[evidence:unknown]]"), /Unknown shared evidence/);
      assert.equal(
          await readFile(join(dir, "work/shared-context.md"), "utf8"),
          "## Entry\nReturns zero. [[evidence:baseline-profile]]");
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
  assert.equal(await readFile(join(output, "shared-context.md"), "utf8"), "");
  const evidence = JSON.parse(await readFile(join(output, "evidence.json"), "utf8"));
  assert.ok(evidence.profiles.some((p: {id: string}) => p.id === "002.1.control-profile"));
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
  const pair = {reference: "001.1", current: "002.1", file: "hot/unit.c"};
  const diff = await irDiff(s, {...pair, symbol: "twice"});
  assert.equal(diff.replay, false);
  assert.match(String(diff.preview), /@@/);
  assert.match(String(diff.preview), /@twice/);
  assert.doesNotMatch(String(diff.preview), /@main/);
  s.analysis.validate([diff.id]);
  const unchanged = await irDiff(s, {...pair, file: "cold/unit.c"});
  assert.equal(unchanged.preview, "No IR changes.");
  assert.equal(await s.inspect("evidence", unchanged.path), "");
  await assert.rejects(irDiff(s, {...pair, symbol: "missing"}), /No IR definition/);
  await assert.rejects(irDiff(s, {...pair, file: "unit.c"}), /found 0/);
  await assert.rejects(irDiff(s, {...pair, current: pair.reference}), /distinct build/);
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
#include <stdio.h>
int main(void) {
  int c;
  while ((c = getchar()) != EOF) putchar(c);
  return 0;
}`);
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
  const recipe = {
    build: [["{compiler}", "app.c", "-o", "{build}/app"]],
    tests: [["{build}/app"]],
    artifact: "{build}/app",
    application: ["app", "fixed argument"]
  };
  await assert.rejects(s.establish({...recipe, application: ["../app"]}), /build-relative/);
  await s.establish(recipe);
  recipe.application[0] = "changed";
  const path = "llvm/lib/Analysis/InlineCost.cpp";
  const diff = `--- a/${path}
+++ b/${path}
@@ -10,3 +10,3 @@
   std::vector<char *> args(argv, argv + argc);
-  args.push_back((char *)"-DFIXTURE_POLICY=0");
+  args.push_back((char *)"-DFIXTURE_POLICY=1");
   args.push_back(nullptr);
`;
  const change = compilerTools(s).find(t => t.name === "change_policy")!;
  const submit = (diff: string) => change.execute(
      "edit", {
        rationale: "Exercise the source build",
        mode: "decision",
        policy: "fixture-choice",
        regions: ["middle-end"],
        invariant: "Preserve program output",
        diff
      } as never,
      undefined, undefined, {} as never);
  const badHeader = diff.replace("@@ -10,3 +10,3 @@", "@@ -1,4 +1,4 @@");
  await assert.rejects(
      submit(badHeader.replace("FIXTURE_POLICY=0", "STALE_CONTEXT")),
      /Hunk at diff line .*does not match.*\n.*Retry the same change/);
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
      s.analysis.validate([detail.id]);
      const record = s.analysis.manifest().diagnostics.find(d => d.id === detail.id);
      assert.equal(record?.report, report.id);
      assert.equal(record?.origin, detail.origin);
      assert.match(
          await readFile(join(s.options.work, detail.path), "utf8"),
          view === "instruction-cost" ? /cost of/ : /body:/);
    }
  }
  const compare = compilerTools(s).find(t => t.name === "ir_diff")!;
  const args = {reference: "baseline", current: "001.1", file: "app.c"};
  const result = await compare.execute("diff", args as never, undefined, undefined, {} as never);
  const diffResult = result.details as {
    id: string;
    replay: boolean;
    preview: string
  };
  assert.equal(diffResult.replay, true);
  assert.match(diffResult.preview, /^-define .*@padding\(/m);
  const removed = await irDiff(s, {...args, symbol: "padding"});
  assert.match(String(removed.preview), /^-define .*@padding\(/m);
  assert.doesNotMatch(String(removed.preview), /@main/);
  const same = await irDiff(s, {...args, current: "001.1.control"});
  assert.equal(same.preview, "No IR changes.");
  assert.equal(same.referenceIR, removed.referenceIR);
  s.analysis.validate([diffResult.id, removed.id, same.id]);
  assert.equal(s.remaining, 0);
  const summary = await s.finish();
  assert.equal(summary.candidate, trial.id);
  assert.equal(summary.level, "policy");
  assert.deepEqual(summary.application?.command, ["app", "fixed argument"]);
  assert.match(summary.application!.directory, /^validation-/);
  for (const name of ["control", "candidate"]) {
    const path = join(s.options.work, summary.application!.directory, name, "compile/build/app");
    assert.equal((await command([path], {input: "round trip"})).out, "round trip");
  }
  const inputs = join(project, "inputs");
  await mkdir(inputs);
  await writeFile(join(inputs, "one"), "hello");
  await writeFile(join(inputs, "two"), "world");
  const report = await command([
    process.execPath, "eval/main.ts", s.options.output, "--work-dir", s.options.work, "--inputs",
    inputs
  ]);
  assert.match(report.out, /^passed /);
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
  const {project, s, call} = await optionSession(t, 1);
  const {file, diff} = optionPatch();
  const exposure = {
    rationale: "Expose the fixture policy",
    files: [file],
    options: [{name: "fixture-policy", defaultValue: 0}],
    diff
  };
  await assert.rejects(
      call("expose_parameters", {...exposure, files: ["llvm/lib/Analysis/Other.cpp"]}), /scope/);
  await assert.rejects(
      call(
          "expose_parameters", {...exposure, options: [{name: "fixture-policy", defaultValue: 1}]}),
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

async function optionSession(t: test.TestContext, limit: number, backend = fixture.backend) {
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
        limit,
        context: []
      },
      backend);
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
  return {project, s, call};
}

function optionPatch() {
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
  return {file, diff};
}

test("a policy without search uses explicit defaults on a full compiler build", async t => {
  const backend =
      llvmBackend({...fixture.backend.compiler, snapshot: undefined}, fixture.backend.parameters);
  const {call} = await optionSession(t, 1, backend);
  const {trial} = await call("change_policy", {
    policy: "local-choice",
    mode: "decision",
    regions: ["middle-end"],
    invariant: "preserve output",
    rationale: "exercise the declared default",
    diff: optionPatch().diff,
    parameters: [{name: "fixture-policy", defaultValue: 1}]
  });
  assert.equal(trial.status, "completed", trial.error);
  assert.equal(trial.samples, 1);
  assert.ok(trial.best.ratio < 1);
});

test("one policy build supports joint search, inheritance and delivery", async t => {
  const {project, s, call} = await optionSession(t, 2);
  const name = "fixture-policy";
  const policy = {
    policy: "local-weight",
    mode: "heuristic",
    regions: ["middle-end"],
    invariant: "preserve output",
    rationale: "test a weighted rule",
    target: {scope: "file", files: ["app.c"]},
    diff: optionPatch().diff.replace("<uint>", "<number>"),
    parameters: [{name, defaultValue: 0}]
  };
  const missing =
      await call("change_policy", {...policy, parameters: [{name: "missing", defaultValue: 0}]});
  assert.equal(missing.trial.status, "blocked");
  assert.match(missing.trial.error, /did not advertise/);
  assert.equal(s.remaining, 2);
  const {trial} = await call("change_policy", {
    ...policy,
    search: {
      tuner: "grid",
      space: [{name, values: [0, 0.65]}, {name: "inline-threshold", values: [10, 20]}]
    }
  });
  assert.equal(trial.status, "completed", trial.error);
  assert.equal(trial.proposal.mode, "heuristic");
  assert.equal(trial.samples, 4);
  assert.equal(trial.level, "policy");
  assert.equal(s.remaining, 1);
  assert.ok(trial.best.ratio < 1);
  assert.equal((await call("compiler_capabilities", {query: name})).total, 0);
  assert.equal((await call("compiler_capabilities", {parent: trial.id, query: name})).total, 1);
  const next = await call("tune_parameters", {
    parent: trial.id,
    rationale: "refine the policy",
    request: {mode: "manual", settings: [{name, value: 0.75}]}
  });
  assert.equal(next.trial.status, "completed", next.trial.error);
  assert.equal(next.trial.level, "policy");
  const runtime = (sample: string) => realpath(join(sample, "candidate/compile/llvm-build"));
  const dir = dirname(dirname(trial.best.bundle));
  assert.equal(await runtime(join(dir, "sample-1")), await runtime(join(dir, "sample-4")));
  assert.equal(
      await runtime(dirname(next.trial.best.bundle)), await runtime(join(dir, "sample-1")));
  const result = await s.finish();
  assert.equal(result.level, "policy");
  const config = JSON.parse(await readFile(join(s.options.output, "config.json"), "utf8"));
  assert.deepEqual(config.plan.parameters[name], ["-mllvm", "--fixture-policy=0.65"]);
  assert.equal(config.plan.exposedParameters[name].kind, "value");
  await command(
      [process.execPath, join(s.options.output, "run.ts"), "--work-dir", join(project, "replay")]);
  await command([join(project, "replay/build/app")]);
});
