import {mkdir, mkdtemp, readdir, readFile, realpath, writeFile} from "node:fs/promises";
import {basename, join, resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {parseArgs} from "node:util";

import {contained} from "../agent/paths.ts";

import {checkCorrectness} from "./compare.ts";

const budgetSeconds = 600;
const usage =
    `npm run evaluate -- BUNDLE [--work-dir DIR] [--inputs DIR] [--output DIR] [-- BINARY ARG...]
Compare a delivered candidate with its final control for up to 600 seconds.
Use --inputs to replay application inputs once. Supply -- BINARY ARG... only for unbound deliveries.`;

async function json(path: string) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function indexedValidation(work: string) {
  const index = await json(join(work, "analysis/index.json"));
  const build = index.builds.find((b: {id: string}) => b.id === "validation");
  if (build?.paired !== "validation.control") throw new Error("Missing paired validation");
  return resolve(work, build.directory, "../../..");
}

async function finalPair(bundle: string, work: string, fallback: string[]) {
  const result = await json(join(bundle, "result.json"));
  if (result.validation !== "passed" || !result.candidate)
    throw new Error("A completed session with a delivered candidate is required");
  const {project, compiler, recipe} = await json(join(bundle, "config.json"));
  if (compiler.frontend?.kind === "triton") throw new Error("Expected a CPU application");
  const {application} = result;
  if (application && fallback.length)
    throw new Error("The delivered application command is already bound");
  if (JSON.stringify(application?.command) !== JSON.stringify(recipe?.application))
    throw new Error("Application command differs from the frozen recipe");
  const command: string[] = application?.command ?? fallback;
  if (!command.length) throw new Error("No application bound. Supply -- BINARY ARG...");
  const directory = await realpath(
      application ? resolve(work, application.directory) : await indexedValidation(work));
  if (!contained(work, directory) || !basename(directory).startsWith("validation-"))
    throw new Error("Invalid final validation directory");
  // Multiple validations can share the same score. Check the delivered recipe and patch too.
  const measurement = await json(join(directory, "measurement.json"));
  if (measurement.baseline !== result.baseline || measurement.candidate !== result.measured ||
      measurement.ratio !== result.ratio)
    throw new Error("Final validation measurements differ from delivery");
  for (const file of ["config.json", "compiler.diff"]) {
    const original = await readFile(join(directory, "bundle", file));
    if (!original.equals(await readFile(join(bundle, file))))
      throw new Error("Final validation differs from delivered " + file);
  }
  return {
    project: String(project),
    candidate: String(result.candidate),
    validation: directory,
    command
  };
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
    options: {"work-dir": {type: "string"}, inputs: {type: "string"}, output: {type: "string"}}
  });
  if (!positionals.length) throw new Error(usage);
  const bundle = await realpath(positionals[0]);
  const work =
      await realpath(values["work-dir"] ?? resolve(bundle, "../../.runs", basename(bundle)));
  const {command, ...pair} = await finalPair(bundle, work, positionals.slice(1));
  const inputs = values.inputs ? await corpus(values.inputs) : undefined;
  const output = values.output ? resolve(values.output) : await mkdtemp(join(work, "eval-"));
  if (values.output) await mkdir(output);
  const start = performance.now();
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
      console.log(report.status, join(report.output, "correctness.json"));
      process.exitCode = report.status === "passed" ? 0 : report.status === "failed" ? 1 : 2;
    } catch (error) {
      console.error(String(error));
      process.exitCode = stop.signal.aborted ? 130 : 2;
    }
  }
}
