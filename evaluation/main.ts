import {mkdir, mkdtemp, readdir, readFile, realpath, stat, writeFile} from "node:fs/promises";
import {basename, isAbsolute, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {parseArgs} from "node:util";

import {contained} from "../agent/paths.ts";

import {checkCorrectness} from "./compare.ts";

const budgetSeconds = 600;
const defaultList = fileURLToPath(new URL("./binaries.json", import.meta.url));
const usage =
    `npm run evaluate -- BUNDLE [--work-dir DIR] [--binaries FILE] [--inputs DIR] [--output DIR]
Compare a delivered candidate with its final control for up to 600 seconds.
Use --inputs to replay a directory of application inputs once.`;

async function json(path: string) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function finalPair(bundle: string, work: string) {
  const result = await json(join(bundle, "result.json"));
  if (result.validation !== "passed" || !result.candidate)
    throw new Error("A completed session with a delivered candidate is required");
  const index = await json(join(work, "analysis/index.json"));
  const build = index.builds.find((b: {id: string}) => b.id === "validation");
  if (build?.paired !== "validation.control") throw new Error("Missing paired validation");
  const directory = await realpath(resolve(work, build.directory, "../../.."));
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
  const {project, compiler} = await json(join(bundle, "config.json"));
  if (compiler.frontend?.kind === "triton") throw new Error("Expected a CPU application");
  return {project: String(project), candidate: String(result.candidate), validation: directory};
}

async function commands(file: string, project: string, validation: string) {
  const list = (await json(file))[basename(project)];
  if (!Array.isArray(list)) throw new Error("No binary list for " + basename(project));
  const selected: string[][] = [];
  for (const argv of list) {
    if (!Array.isArray(argv) || !argv.length || !argv.every(arg => typeof arg === "string") ||
        !argv[0] || isAbsolute(argv[0]) || argv[0].split("/").includes(".."))
      throw new Error("Expected a build-relative executable and string arguments");
    const exists = (name: string) =>
        stat(join(validation, name, "compile/build", argv[0]))
            .then(s => s.isFile(), e => e.code === "ENOENT" ? false : Promise.reject(e));
    const control = await exists("control"), candidate = await exists("candidate");
    if (control !== candidate) throw new Error("Only one build contains " + argv[0]);
    if (control) selected.push(argv);
  }
  if (!selected.length) throw new Error("No listed binary in the final builds");
  return selected;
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
      "work-dir": {type: "string"},
      binaries: {type: "string", default: defaultList},
      inputs: {type: "string"},
      output: {type: "string"}
    }
  });
  if (positionals.length !== 1) throw new Error(usage);
  const bundle = await realpath(positionals[0]);
  const work =
      await realpath(values["work-dir"] ?? resolve(bundle, "../../.runs", basename(bundle)));
  const pair = await finalPair(bundle, work);
  const binaries = await commands(values.binaries, pair.project, pair.validation);
  const inputs = values.inputs ? await corpus(values.inputs) : undefined;
  const output = values.output ? resolve(values.output) : await mkdtemp(join(work, "evaluation-"));
  if (values.output) await mkdir(output);
  const start = performance.now();
  const checks = [];
  for (const [index, command] of binaries.entries()) {
    const remaining = budgetSeconds * 1000 - (performance.now() - start);
    const ms = Math.max(1, Math.floor(remaining / (binaries.length - index)));
    const directory = String(index + 1);
    const check = await checkCorrectness(
        {...pair, command, output: join(output, directory), inputs}, ms, signal);
    checks.push({command, directory, ...check});
  }
  const status = checks.some(c => c.status === "failed") ? "failed" :
      checks.every(c => c.status === "passed")           ? "passed" :
                                                           "inconclusive";
  const report = {
    status,
    bundle,
    ...pair,
    budgetSeconds,
    elapsedSeconds: (performance.now() - start) / 1000,
    inputs: values.inputs ? resolve(values.inputs) : undefined,
    checks
  };
  await writeFile(join(output, "correctness.json"), JSON.stringify(report, null, 2) + "\n");
  return {output, ...report};
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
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
