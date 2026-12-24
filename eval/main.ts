import {mkdir, mkdtemp, readdir, readFile, realpath, writeFile} from "node:fs/promises";
import {basename, join, resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {parseArgs} from "node:util";

import {heldoutRecipe} from "../benchmarks/cpp/index.ts";
import {contained} from "../agent/paths.ts";

import {evaluatePerformance} from "./performance.ts";
import {checkCorrectness} from "./compare.ts";

const budgetSeconds = 600;
const usage =
    `npm run evaluate -- BUNDLE [--work-dir DIR] [--inputs DIR] [--output DIR] [-- BINARY ARG...]
npm run evaluate -- BUNDLE --performance [--heldout COMMAND.json] [--work-dir DIR] [--output DIR]
Compare a delivered candidate with its paired control. Correctness checks have a 600-second budget.
Use --inputs to replay application inputs once. Supply -- BINARY ARG... only for unbound deliveries.`;

async function json(path: string) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function indexedPair(work: string, id: string) {
  const index = await json(join(work, "analysis/index.json"));
  const build = index.builds.find((b: {id: string}) => b.id === id);
  if (build?.paired !== id + ".control") throw new Error("Missing paired build");
  return resolve(work, build.directory, "../../..");
}

async function finalPair(bundle: string, work: string, needsCommand: boolean) {
  const result = await json(join(bundle, "result.json"));
  const {selection, application} = result;
  if (!result.candidate || (!selection && result.validation !== "passed"))
    throw new Error("A completed session with a delivered candidate is required");
  const config = await json(join(bundle, "config.json"));
  if (JSON.stringify(application?.command) !== JSON.stringify(config.recipe?.application))
    throw new Error("Application command differs from the frozen recipe");
  if (needsCommand && !application)
    throw new Error("No application bound. Supply -- BINARY ARG...");
  if (application && selection && application.directory !== selection.directory)
    throw new Error("Application directory differs from selected sample");
  let directory: string;
  if (selection) {
    directory = await realpath(resolve(work, selection.directory));
    const sample = basename(directory).match(/^sample-([1-9][0-9]*)$/);
    if (!sample || selection.build !== result.candidate + "." + sample[1] ||
        directory !== await indexedPair(work, selection.build))
      throw new Error("Invalid selected sample");
  } else {
    directory = await realpath(
        application ? resolve(work, application.directory) : await indexedPair(work, "validation"));
    if (!basename(directory).startsWith("validation-"))
      throw new Error("Invalid validation directory");
  }
  if (!contained(work, directory)) throw new Error("Measurement escapes session");
  const measurement = await json(join(directory, "measurement.json"));
  if (measurement.baseline !== result.baseline || measurement.candidate !== result.measured ||
      measurement.ratio !== result.ratio)
    throw new Error("Selected measurements differ from delivery");
  for (const file of ["config.json", "compiler.diff"]) {
    const original = await readFile(join(directory, "bundle", file));
    if (!original.equals(await readFile(join(bundle, file))))
      throw new Error("Selected build differs from delivered " + file);
  }
  if (result.benchmarkCpu !== measurement.benchmarkCpu)
    throw new Error("Benchmark CPU differs from delivery");
  return {result, config, directory};
}

async function corpus(directory: string) {
  const files = (await readdir(directory, {withFileTypes: true}))
                    .filter(entry => entry.isFile())
                    .map(entry => resolve(directory, entry.name))
                    .sort();
  if (!files.length) throw new Error("Expected regular input files in " + directory);
  return files;
}

export async function evaluate(args: string[], signal?: AbortSignal) {
  const {values, positionals} = parseArgs({
    args,
    allowPositionals: true,
    options: {
      performance: {type: "boolean"},
      heldout: {type: "string"},
      "work-dir": {type: "string"},
      inputs: {type: "string"},
      output: {type: "string"}
    }
  });
  if (!positionals.length) throw new Error(usage);
  const bundle = await realpath(positionals[0]);
  const work =
      await realpath(values["work-dir"] ?? resolve(bundle, "../../.runs", basename(bundle)));
  const {result, config, directory: selected} =
      await finalPair(bundle, work, !values.performance && positionals.length === 1);
  const start = performance.now();
  async function destination() {
    if (!values.output) return mkdtemp(join(work, "eval-"));
    const output = resolve(values.output);
    await mkdir(output);
    return output;
  }
  if (values.performance) {
    if (values.inputs || positionals.length > 1) throw new Error(usage);
    const fixed = await heldoutRecipe(config.recipe);
    if (fixed && values.heldout) throw new Error("The held-out workload is predefined");
    const extra = fixed?.benchmark ?? (values.heldout ? await json(values.heldout) : undefined);
    const output = await destination();
    const measurements = await evaluatePerformance(
        {...config, benchmarkCpu: result.benchmarkCpu}, selected, output, extra, signal);
    const report = {
      status: "completed",
      bundle,
      candidate: result.candidate,
      selection: result.selection,
      workload: fixed ? {...config.recipe.workload, heldout: fixed.cases} : undefined,
      elapsedSeconds: (performance.now() - start) / 1000,
      ...measurements
    };
    await writeFile(join(output, "performance.json"), JSON.stringify(report, null, 2) + "\n");
    return {output, ...report};
  }
  if (values.heldout) throw new Error("--heldout requires --performance");
  const {project, compiler} = config;
  if (compiler.frontend?.kind === "triton") throw new Error("Expected a CPU application");
  const {application} = result;
  if (application && positionals.length > 1)
    throw new Error("The delivered application command is already bound");
  const command: string[] = application?.command ?? positionals.slice(1);
  if (!command.length) throw new Error("Empty application command");
  const pair = {
    project: String(project),
    candidate: String(result.candidate),
    validation: selected
  };
  const inputs = values.inputs ? await corpus(values.inputs) : undefined;
  const output = await destination();
  const directory = "1";
  const check = await checkCorrectness(
      {...pair, command, output: join(output, directory), inputs}, budgetSeconds * 1000, signal);
  const report = {
    status: check.status,
    bundle,
    ...pair,
    budgetSeconds,
    elapsedSeconds: (performance.now() - start) / 1000,
    inputs: values.inputs ? resolve(values.inputs) : undefined,
    checks: [{command, directory, ...check}]
  };
  await writeFile(join(output, "correctness.json"), JSON.stringify(report, null, 2) + "\n");
  return {output, ...report};
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args[0] === "--help") {
    console.log(usage);
  } else {
    const stop = new AbortController();
    process.once("SIGINT", () => stop.abort());
    try {
      const report = await evaluate(args, stop.signal);
      console.log(
          report.status,
          join(report.output, "search" in report ? "performance.json" : "correctness.json"));
      process.exitCode = report.status === "passed" || report.status === "completed" ? 0 :
          report.status === "failed"                                                 ? 1 :
                                                                                       2;
    } catch (error) {
      console.error(String(error));
      process.exitCode = stop.signal.aborted ? 130 : 2;
    }
  }
}
