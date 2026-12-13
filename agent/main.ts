#!/usr/bin/env node
import {parseArgs} from "node:util";
import {resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {systemPrompt, taskPrompt} from "./prompt.ts";
import {randomUUID} from "node:crypto";
import {createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices, InteractiveMode, SessionManager} from "@earendil-works/pi-coding-agent";
import {Session} from "./session.ts";
import {llvmDiagnostics} from "./tools/analysis.ts";
import {openLLVM} from "./compiler/llvm/backend.ts";
import {compilerTools} from "./tools/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const help = `CompilerAgent: build a customized compiler for a project
  -C, --project DIR                project to compile (default: current directory)
      --objective code-size|performance
  -n, --max-experiments N          required experiment rounds (default: 5)
      --compiler-source DIR        LLVM checkout for baseline and patch builds (default: third_party/llvm-project)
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
      "max-experiments": {type: "string", short: "n", default: "5"},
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
  const id = "session-" + randomUUID();
  const backend = await openLLVM(v["compiler-source"] ?? v["llvm-source"]);
  const s = await Session.create(
      {
        project: v.project ?? ".",
        objective: v.objective,
        limit: Number(v["max-experiments"]),
        work: v["work-dir"] ?? resolve(root, ".runs", id),
        output: v.output ?? resolve(root, "outputs", id),
        context: v["shared-context"] ?? []
      },
      backend);
  console.error("Experiment directory:", s.options.work);
  console.error("Required experiment rounds:", s.options.limit);
  const tools = [...compilerTools(s), llvmDiagnostics(s)];
  const services = await createAgentSessionServices({
    cwd: s.options.work,
    resourceLoaderOptions: {
      systemPrompt,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["mcp", "codemode"],
    }
  });
  const model =
      v.model && services.modelRuntime.getModels().find(m => m.provider + "/" + m.id === v.model);
  if (v.model && !model) throw new Error("unknown Pi model: " + v.model);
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
    result.session.agent.subscribe(event => {
      if (s.finished || event.type !== "turn_end" || event.message.role !== "assistant" ||
          event.message.stopReason !== "stop" || event.message.content.some(p => p.type === "toolCall"))
        return;
      const text = s.remaining ?
          `Continue the experiment. ${
              s.remaining} counted round(s) remain. Use run_status and take the next experimental step.` :
          "All experiment rounds are complete. Call finish for validation and delivery.";
      result.session.agent.followUp({role: "user", content: text, timestamp: Date.now()});
    });
    return {...result, services, diagnostics: services.diagnostics};
  }, {
    cwd: s.options.work,
    agentDir: services.agentDir,
    sessionManager: SessionManager.create(s.options.work, resolve(s.options.work, "trajectory"))
  });
  const task = taskPrompt(s.options.project, s.options.objective, s.remaining);
  try {
    if (!v["no-tui"] && process.stdin.isTTY && process.stdout.isTTY) {
      await new InteractiveMode(runtime, {initialMessage: task}).run();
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
        await pi.prompt(task);
      } finally {
        process.removeListener("SIGINT", stop);
      }
    }
    if (!s.finished)
      throw new Error("Session ended before verified delivery. Evidence: " + s.options.work);
    console.log("Compiler bundle:", s.options.output);
  } finally {
    await runtime.dispose();
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  launch(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
