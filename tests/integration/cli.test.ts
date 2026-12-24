import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import type {AddressInfo} from "node:net";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import test from "node:test";
import {promisify} from "node:util";

import {compilerFixture} from "../llvm-fixture.ts";

// Exercise Pi's real provider adapter, schema registration, loop and delivery.
// Only the model responses are scripted. Build, correctness and timings are real.
test("unattended CLI exposes internal tools and publishes a measured performance bundle", async t => {
  const dir = await mkdtemp(join(tmpdir(), "compiler-cli-"));
  const fixture = await compilerFixture();
  t.after(() => rm(fixture.root, {recursive: true, force: true}));
  const pi = join(dir, "pi"), project = join(dir, "project"), output = join(dir, "out");
  await mkdir(pi);
  await mkdir(project);
  await writeFile(join(project, "main.c"), "int main(void) { return 0; }\n");
  const calls: ([string, object]|null)[] = [
    [
      "baseline", {
        build: [["{compiler}", "{project}/main.c", "-o", "{build}/app"]],
        tests: [["{build}/app"]],
        benchmark: process.platform === "linux" ?
            [
              "sh", "-ec",
              `awk '/^Cpus_allowed_list:/ {print $2}' /proc/self/status >> "{build}/cpus"
               exec "{build}/app"`
            ] :
            ["{build}/app"]
      }
    ],
    ["inspect", {area: "skills", path: "tune_pass_order.md"}],
    ["rank_functions", {}],
    ["compiler_capabilities", {parent: "baseline", scope: "all", query: "inline"}],
    ["finish", {}],
    null,
    [
      "tune_parameters", {
        rationale: "Compare inliner thresholds",
        request: {
          mode: "automatic",
          tuner: "grid",
          space: [{name: "inline-threshold", min: 5, max: 75, step: 5}]
        }
      }
    ],
    ["collect_profile", {build: "001.3"}],
    [
      "write_shared_context",
      {notes: "The entry point returns a constant. [[evidence:baseline-profile]]"}
    ],
    ["edit_shared_context", {before: "a constant", after: "zero"}],
    ["finish", {}],
  ];
  let turn = 0;
  let reportUsage = true;
  let initialInstructions = "";
  const advertised = new Set<string>();
  let responsesTools: {name: string; strict?: boolean; parameters: {required?: string[]}}[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    if (req.url === "/v1/responses") {
      responsesTools = input.tools;
      res.writeHead(400, {"Content-Type": "application/json"});
      res.end(JSON.stringify({error: {message: "Request captured"}}));
      return;
    }
    if (turn === 0) initialInstructions = JSON.stringify([input.messages, input.tools]);
    for (const item of input.tools ?? []) advertised.add(item.function.name);
    const call = calls[turn++];
    res.writeHead(200, {"Content-Type": "text/event-stream"});
    const chunk = (delta: object, finish: string|null) => {
      const data = {
        id: "response",
        object: "chat.completion.chunk",
        created: 0,
        model: "test",
        usage: finish && reportUsage ? {prompt_tokens: 100, completion_tokens: 10, total_tokens: 110} :
                                       undefined,
        choices: [{index: 0, delta, finish_reason: finish}]
      };
      res.write("data: " + JSON.stringify(data) + "\n\n");
    };
    if (call)
      chunk(
          {
            role: "assistant",
            tool_calls: [{
              index: 0,
              id: "call" + turn,
              type: "function",
              function: {name: call[0], arguments: JSON.stringify(call[1])}
            }]
          },
          null);
    else
      chunk({role: "assistant", content: "Experiment update."}, null);
    chunk({}, call ? "tool_calls" : "stop");
    res.end("data: [DONE]\n\n");
  });
  t.after(async () => {
    server.close();
    await rm(dir, {recursive: true, force: true});
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1";
  await writeFile(join(pi, "models.json"), JSON.stringify({
    providers: {
      localtest: {
        baseUrl: url,
        api: "openai-completions",
        apiKey: "test",
        models: [
          {id: "responses", api: "openai-responses", contextWindow: 32768, maxTokens: 4096}, {
            id: "test",
            contextWindow: 32768,
            maxTokens: 4096,
            cost: {input: 10, output: 100, cacheRead: 1, cacheWrite: 10}
          }
        ],
      }
    }
  }));
  const run = (work: string, out: string, ...limits: string[]) => promisify(execFile)(
      process.execPath,
      [
        "agent/main.ts", "--compiler-source", fixture.source, "-C", project, "--objective",
        "performance", ...limits, "--output", out, "--work-dir", join(dir, work), "--no-tui", "-m",
        work === "schema" ? "localtest/responses" : "localtest/test"
      ],
      {
        env: {...process.env, PI_CODING_AGENT_DIR: pi, COMPILER_AGENT_LLVM_CACHE: fixture.cache},
        timeout: 180000
      });
  await assert.rejects(run("schema", join(dir, "schema-out"), "-n", "1"), /Request captured/);
  const rank = responsesTools.find(t => t.name === "rank_functions");
  assert.equal(rank?.strict, false);
  assert.deepEqual(rank?.parameters.required ?? [], []);
  assert.deepEqual(
      responsesTools.find(t => t.name === "write_shared_context")?.parameters.required, ["notes"]);
  await run("work", output, "-n", "1");
  assert.ok(advertised.has("tune_pass_order"));
  assert.ok(advertised.has("rank_functions"));
  assert.ok(!advertised.has("query_functions"));
  for (const file of await readdir("skills")) assert.ok(initialInstructions.includes(file), file);
  assert.doesNotMatch(initialInstructions, /request\.target\.symbol/);
  assert.doesNotMatch(
      initialInstructions,
      /deflate\.c|longest_match|cold initialization code|instcombine<no-verify-fixpoint>/i);
  const traces = await readdir(join(dir, "work/trajectory"));
  const trace = await readFile(
      join(dir, "work/trajectory", traces.find(name => name.endsWith(".jsonl"))!), "utf8");
  assert.match(trace, /"role":"toolResult"/);
  assert.match(trace, /"name":"write_shared_context"/);
  assert.match(trace, /"name":"rank_functions"/);
  assert.match(trace, /request\.target\.symbol/);
  assert.match(trace, /"matchingUnits":/);
  const result = trace.split("\n")
                     .filter(Boolean)
                     .map(line => JSON.parse(line).message)
                     .find(m => m?.toolName === "compiler_capabilities");
  assert.ok(result.details.total > 0);
  const overview = await readFile(join(output, "shared-context.md"), "utf8");
  assert.equal(overview, await readFile(join(dir, "work/shared-context.md"), "utf8"));
  assert.equal(overview, "The entry point returns zero. [[evidence:baseline-profile]]");
  const evidence = JSON.parse(await readFile(join(output, "evidence.json"), "utf8"));
  assert.equal(evidence.profiles[0].id, "baseline-profile");
  assert.equal(evidence.profiles[0].metric, "cpu-samples");
  assert.deepEqual((await readdir(output)).filter(name => name.endsWith(".profile.json")), []);
  const work = join(dir, "work");
  const profile = JSON.parse(await readFile(join(work, "baseline.profile.json"), "utf8"));
  const candidateProfile = JSON.parse(await readFile(join(work, "001.3.profile.json"), "utf8"));
  assert.equal(candidateProfile.metric, "cpu-samples");
  assert.equal(candidateProfile.build, "001.3");
  assert.equal(profile.metric, "cpu-samples");
  assert.ok(profile.rows.length || profile.issue);
  assert.ok(!advertised.has("bash"));
  const history = JSON.parse(await readFile(join(output, "candidates.json"), "utf8"));
  assert.equal(history.length, 1);
  assert.equal(history[0].status, "completed", JSON.stringify(history));
  const best = history[0].best;
  const {samples} = JSON.parse(await readFile(join(best.bundle, "../measurement.json"), "utf8"));
  const meanTime = (times: number[]) => {
    assert.equal(times.length, 5);
    return times.reduce((total, time) => total + time, 0) / times.length;
  };
  assert.equal(best.baseline, meanTime(samples.control));
  assert.equal(best.candidate, meanTime(samples.candidate));
  assert.equal(best.ratio, best.candidate / best.baseline);
  const delivered = JSON.parse(await readFile(join(output, "result.json"), "utf8"));
  assert.equal(delivered.objective, "performance");
  assert.equal(delivered.validation, undefined);
  assert.equal(delivered.ratio, Math.min(best.ratio, 1));
  assert.ok(!(await readdir(work)).some(name => name.startsWith("validation-")));
  const initial = JSON.parse(await readFile(join(work, "baseline.json"), "utf8"));
  const selected = best.ratio < 1 ? best : initial.result;
  assert.equal(delivered.baseline, selected.baseline);
  assert.equal(delivered.measured, selected.candidate);
  assert.equal(join(work, delivered.selection.directory), dirname(selected.bundle));
  if (process.platform === "linux") {
    const cpu = initial.benchmarkCpu;
    assert.ok(Number.isInteger(cpu));
    assert.equal(delivered.benchmarkCpu, cpu);
    const runs = [dirname(initial.result.bundle), dirname(best.bundle)];
    for (const dir of runs) {
      const measurement = JSON.parse(await readFile(join(dir, "measurement.json"), "utf8"));
      assert.equal(measurement.benchmarkCpu, cpu);
      for (const variant of Object.keys(measurement.samples)) {
        const cpus = await readFile(join(dir, variant, "compile/build/cpus"), "utf8");
        assert.equal(cpus, (cpu + "\n").repeat(6));
      }
    }
  }

  const baseline = calls[0];
  for (const [name, limit, usage, expectedTurns] of [
           ["dollars", "0.003", true, 2], ["early", "0.008", true, 4], ["unpriced", "1", false, 1]] as
       const) {
    await t.test(name, async () => {
      turn = 0;
      reportUsage = usage;
      calls.splice(0, calls.length, baseline, name === "early" ? ["finish", {}] : null);
      if (name === "early")
        calls.push([
          "tune_parameters", {
            rationale: "Measure the next candidate after a premature finish",
            request: {mode: "manual", settings: [{name: "inline-threshold", value: 5}]}
          }
        ]);
      const out = join(dir, name + "-out");
      const limits = name === "unpriced" ? ["-n", "8"] : [];
      await run(name, out, "--max-usd", limit, ...limits);
      assert.equal(turn, expectedTurns);
      const result = JSON.parse(await readFile(join(out, "result.json"), "utf8"));
      const budget = JSON.parse(await readFile(join(dir, name, "budget.json"), "utf8"));
      assert.deepEqual(result.budget, budget);
      assert.equal(result.experiments, name === "early" ? 1 : 0);
      assert.equal(result.validation, undefined);
      if (!result.experiments) assert.equal(result.selection.build, "baseline");
      assert.equal(budget.unpricedCalls, usage ? 0 : 1);
      assert.equal(budget.spentUsd, usage ? expectedTurns * 0.002 : 0);
      assert.equal(budget.stopReason, usage ? "USD limit reached" : "model cost unavailable");
    });
  }
});
