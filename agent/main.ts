#!/usr/bin/env node
import {writeFile} from "node:fs/promises";
import {parseArgs} from "node:util";
import {resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {fixedRecipe} from "../eval/benchmarks/cpp/index.ts";
import {systemPrompt, taskPrompt} from "./prompt.ts";
import {randomUUID} from "node:crypto";
import {createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices, InteractiveMode, SessionManager} from "@earendil-works/pi-coding-agent";
import {Session} from "./session.ts";
import {openLLVM, openRust, openTriton} from "./compiler/llvm/backend.ts";
import {compilerTools} from "./tools/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const help = `Tailor: build a customized compiler for a project
  -C, --project DIR                project to compile (default: current directory)
      --objective code-size|performance
  -n, --max-experiments N          required rounds (default: 5), or a ceiling with --max-usd
      --max-usd USD                stop model requests after a response reaches the budget (last call may exceed it)
      --toolchain llvm|rustc|triton   compiler frontend (default: llvm)
      --python FILE                Python environment with the pinned Triton distribution
      --rustc FILE                 rustc binary matching third_party/rust
      --compiler-source DIR        override the selected toolchain's LLVM source checkout
      --shared-context FILE        snapshot evidence into the session (repeatable)
      --work-dir DIR               new scratch directory
      --output DIR                 new compiler bundle directory
  -m, --model PROVIDER/MODEL       select a Pi model
      --no-tui                     run unattended and print progress
  -h, --help                       show usage`;

export async function launch(args: string[]) {
  const {values: v} = parseArgs({
    args,
    options: {
      project: {type: "string", short: "C"},
      objective: {type: "string", default: "code-size"},
      "max-experiments": {type: "string", short: "n"},
      "max-usd": {type: "string"},
      toolchain: {type: "string", default: "llvm"},
      rustc: {type: "string"},
      python: {type: "string"},
      "compiler-source": {type: "string"},
      "llvm-source": {type: "string"},
      "shared-context": {type: "string", multiple: true},
      "work-dir": {type: "string"},
      output: {type: "string"},
      model: {type: "string", short: "m"},
      "no-tui": {type: "boolean"},
      help: {type: "boolean", short: "h"},
    }
  });
  if (v.help) {
    console.log(help);
    return;
  }
  if (v.objective !== "code-size" && v.objective !== "performance") throw new Error("invalid objective");
  const maxUsd = v["max-usd"] === undefined ? undefined : Number(v["max-usd"]);
  if (maxUsd !== undefined && (!Number.isFinite(maxUsd) || maxUsd <= 0))
    throw new Error("--max-usd requires a positive finite amount");
  const limit = v["max-experiments"] === undefined ? (maxUsd === undefined ? 5 : undefined) :
                                                     Number(v["max-experiments"]);
  const id = "session-" + randomUUID();
  const startedAt = performance.now();
  if (v.toolchain !== "llvm" && v.toolchain !== "rustc" && v.toolchain !== "triton")
    throw new Error("Expected --toolchain llvm, rustc or triton");
  if (v.rustc && v.toolchain !== "rustc") throw new Error("--rustc requires --toolchain rustc");
  if (v.python && v.toolchain !== "triton") throw new Error("--python requires --toolchain triton");
  const source = v["compiler-source"] ?? v["llvm-source"];
  const backend = v.toolchain === "triton" ? await openTriton(source, v.python ?? "python3") :
      v.toolchain === "rustc"              ? await openRust(source, v.rustc) :
                                             await openLLVM(source);
  const s = await Session.create(
      {
        project: v.project ?? ".",
        objective: v.objective,
        limit,
        maxUsd,
        work: v["work-dir"] ?? resolve(root, ".runs", id),
        output: v.output ?? resolve(root, "outputs", id),
        context: v["shared-context"] ?? []
      },
      backend, startedAt);
  console.error("Experiment directory:", s.options.work);
  if (maxUsd !== undefined) console.error("Model budget (USD):", maxUsd);
  if (limit !== undefined)
    console.error(
        maxUsd === undefined ? "Required experiment rounds:" : "Maximum experiment rounds:", limit);
  const recipe = v.toolchain === "llvm" && v.objective === "performance" ?
      await fixedRecipe(s.options.project) :
      undefined;
  if (recipe) {
    console.error("Fixed workload:", recipe.workload);
    await s.establish(recipe);
    console.error("Measured baseline:", s.status().baseline?.baseline, "seconds");
  }
  const tools = compilerTools(s).filter(t => !recipe || t.name !== "baseline");
  const services = await createAgentSessionServices({
    cwd: s.options.work,
    resourceLoaderOptions: {
      systemPrompt: systemPrompt(recipe?.workload),
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["mcp", "codemode"],
    }
  });
  // Responses may enforce all fields when strict is omitted. Let Pi send strict:false
  // for optional tool arguments unless the provider explicitly disables the field.
  const {modelRuntime} = services;
  const stream = modelRuntime.streamSimple.bind(modelRuntime);
  modelRuntime.streamSimple = (model, context, options) => {
    if (model.api === "openai-responses")
      model = {...model, compat: {supportsStrictMode: true, ...model.compat}};
    return stream(model, context, options);
  };
  const model = v.model && modelRuntime.getModels().find(m => m.provider + "/" + m.id === v.model);
  if (v.model && !model) throw new Error("unknown Pi model: " + v.model);
  const budget = s.budget;
  const closed = () => s.finished || (budget !== undefined && s.explorationComplete);
  if (budget) {
    // Keep background cache warming from competing with an experimental model request.
    services.settingsManager.getCacheWarmingMode = () => "off";
    budget.attach(modelRuntime, closed);
  }
  const runtime = await createAgentSessionRuntime(async target => {
    const result = await createAgentSessionFromServices({
      services,
      sessionManager: target.sessionManager,
      sessionStartEvent: target.sessionStartEvent,
      model: model || undefined,
      noTools: "all",
      tools: tools.map(t => t.name),
      customTools: tools
    });
    result.session.agent.toolExecution = "sequential";
    if (budget) {
      const finishTurn = result.session.agent.finishTurn;
      result.session.agent.finishTurn = async (turn, signal) => {
        const decision = await finishTurn?.(turn, signal);
        return closed() ? {action: "end"} : decision ?? undefined;
      };
    }
    result.session.agent.subscribe(event => {
      if (closed() || event.type !== "turn_end" || event.message.role !== "assistant" ||
          event.message.stopReason !== "stop" || event.message.content.some(p => p.type === "toolCall"))
        return;
      const text = budget ?
          `Remaining model budget: USD ${
              budget.status()
                  .remainingUsd}. Use the remaining budget to investigate the next hypothesis.` :
          s.remaining ?
          `Continue the experiment. ${
              s.remaining} counted round(s) remain. Use run_status and take the next experimental step.` :
          "All experiment rounds are complete. Call finish for delivery.";
      result.session.agent.followUp({role: "user", content: text, timestamp: Date.now()});
    });
    return {...result, services, diagnostics: services.diagnostics};
  }, {
    cwd: s.options.work,
    agentDir: services.agentDir,
    sessionManager: SessionManager.create(s.options.work, resolve(s.options.work, "trajectory"))
  });
  const task = taskPrompt(
      s.options.project, s.options.objective, s.remaining, maxUsd, backend.compiler.frontend?.kind,
      recipe?.workload);
  const prompt = async () => {
    try {
      await runtime.session.prompt(task);
    } catch (error) {
      if (!budget?.stopReason) throw error;
    }
  };
  try {
    if (!v["no-tui"] && process.stdin.isTTY && process.stdout.isTTY) {
      const ui = new InteractiveMode(runtime, {initialMessage: task});
      if (budget) {
        try {
          await ui.init();
          await prompt();
        } finally {
          ui.stop();
        }
      } else {
        await ui.run();
      }
    } else {
      const pi = runtime.session;
      const stop = () => {
        void pi.abort();
      };
      process.once("SIGINT", stop);
      pi.subscribe(event => {
        if (event.type === "tool_execution_start") console.error("Tool:", event.toolName);
        if (event.type === "message_end" && event.message.role === "assistant") {
          if (event.message.errorMessage) console.error(event.message.errorMessage);
          for (const part of event.message.content)
            if (part.type === "text") console.error(part.text);
        }
      });
      try {
        await prompt();
      } finally {
        process.removeListener("SIGINT", stop);
      }
    }
    if (budget && closed() && !s.finished) {
      if (!s.status().baseline)
        throw new Error(
            `${budget.stopReason}. No measured baseline for delivery. Evidence: ${s.options.work}`);
      await s.finish();
    }
    if (!s.finished)
      throw new Error("Session ended before delivery. Evidence: " + s.options.work);
    console.log("Compiler bundle:", s.options.output);
  } finally {
    await runtime.dispose();
    if (budget) {
      const status = budget.status();
      await writeFile(resolve(s.options.work, "budget.json"), JSON.stringify(status, null, 2) + "\n");
      console.error("Model budget:", JSON.stringify(status));
    }
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  launch(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
