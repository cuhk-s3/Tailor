import {type Plan, type Setup, type Measurement, Rejected} from "../customization.ts";
import {applicationPath} from "../application.ts";
import {contained} from "../../paths.ts";
import {copyFile, mkdir, readFile, realpath, writeFile} from "node:fs/promises";
import {dirname, join, resolve} from "node:path";
import {isolated} from "./sandbox.ts";
import {incrementalCompiler} from "./incremental.ts";
import {fileURLToPath} from "node:url";
import {argumentsFor} from "./build.ts";
import {CommandError} from "./process.ts";

const lib = dirname(fileURLToPath(import.meta.url));
export function textBytes(report: string) {
  let total = 0;
  for (const line of report.split("\n")) {
    const match = /^\s*(?:__text|\.text(?:\.\S+)?)\s+(\d+)\s+\S+\s*$/.exec(line);
    if (match) total += Number(match[1]);
  }
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error("No measurable text section");
  return total;
}
export async function stage(setup: Setup, plan: Plan, dir: string) {
  await mkdir(dir);
  const {patch, ...settings} = plan;
  await writeFile(
      join(dir, "config.json"),
      JSON.stringify(
          {
            project: setup.project,
            recipe: setup.recipe,
            objective: setup.objective,
            compiler: setup.compiler,
            plan: settings
          },
          null, 2));
  await writeFile(join(dir, "compiler.diff"), patch);
  const frontend = setup.compiler.frontend?.kind;
  const driver = frontend === "triton" ? "triton_driver.py" :
      frontend === "rustc"             ? "rust.ts" :
                                         "driver.ts";
  for (const file of [driver, "process.ts", "incremental.ts", "sandbox.ts"])
    await copyFile(join(lib, file), join(dir, file));
  await copyFile(join(lib, "build.ts"), join(dir, "run.ts"));
}

// Search needs the patched option catalog before the first project build.
export async function prepareCompiler(
    setup: Setup, plan: Plan, directory: string, signal?: AbortSignal) {
  const bundle = join(directory, "compiler");
  await stage(setup, plan, bundle);
  const log = join(directory, "llvm-build.log");
  try {
    const runtime = await incrementalCompiler(
        setup.compiler, join(bundle, "compiler.diff"),
        join(setup.sessionWork ?? directory, "llvm-incremental"), log, signal);
    if (runtime) return runtime;
    const work = join(directory, "prepared");
    await isolated(
        [process.execPath, join(bundle, "run.ts"), "--compiler-only", work], directory, directory,
        log, signal, 10_800_000);
    return join(work, "llvm-build/bin", setup.compiler.frontend ? "opt" : "clang");
  } catch (error) {
    if (error instanceof CommandError) throw new Rejected(error.message);
    throw error;
  }
}

async function benchmarkPrefix(setup: Setup): Promise<string[]> {
  if (process.platform !== "linux" || setup.compiler.frontend?.kind === "triton") return [];
  if (setup.benchmarkCpu === undefined) {
    // Linux lists allowed CPUs in ascending ranges, including sparse container CPU sets.
    const status = await readFile("/proc/self/status", "utf8");
    const list = /^Cpus_allowed_list:[ \t]+([0-9,-]+)$/m.exec(status)?.[1];
    const last = list?.match(/\d+$/);
    if (!last) throw new Error("Cannot determine Linux benchmark CPU affinity");
    setup.benchmarkCpu = Number(last[0]);
  }
  return ["taskset", "-c", String(setup.benchmarkCpu)];
}

export async function measure(
    setup: Setup, plan: Plan, directory: string, control?: string, signal?: AbortSignal,
    preparedCompiler?: string): Promise<Measurement> {
  const bundle = join(directory, "bundle");
  await stage(setup, plan, bundle);
  const variants = control ? [["control", control], ["candidate", bundle]] : [["control", bundle]];
  let values = new Map<string, number[]>();
  async function run(name: string, argv: string[], label: string, timeout?: number) {
    try {
      return await isolated(
          argv, join(directory, name), setup.project, join(directory, name + "-" + label + ".log"),
          signal, timeout);
    } catch (error) {
      if (name === "candidate" && error instanceof CommandError) throw new Rejected(error.message);
      throw error;
    }
  }
  const vars = (name: string) =>
      ({project: setup.project, build: join(directory, name, "compile", "build")});
  for (const [name, source] of variants) {
    const root = join(directory, name);
    await mkdir(root);
    values.set(name, []);
    const build = [process.execPath, join(source, "run.ts"), "--work-dir", join(root, "compile")];
    if (name === "control" && control && plan.functionTargets)
      build.push("--trace-files", JSON.stringify(Object.keys(plan.functionTargets)));
    if (name === "candidate" && plan.patch && setup.sessionWork) {
      try {
        const clang =
            preparedCompiler ??
            await incrementalCompiler(
                setup.compiler, join(bundle, "compiler.diff"),
                join(setup.sessionWork, "llvm-incremental"), join(directory, "llvm-build.log"), signal);
        if (clang) build.push("--prepared-compiler", clang);
      } catch (error) {
        if (error instanceof CommandError) throw new Rejected(error.message);
        throw error;
      }
    }
    await run(name, build, "build", 10_800_000);
    for (const [i, argv] of setup.recipe.tests.entries())
      await run(name, argumentsFor(argv, vars(name)), "test-" + i);
    if (setup.recipe.application) {
      try {
        await applicationPath(vars(name).build, setup.recipe.application);
      } catch (error) {
        if (name === "candidate") throw new Rejected(String(error));
        throw error;
      }
    }
    if (setup.objective === "code-size") {
      const invalid = (message: string) =>
          name === "candidate" ? new Rejected(message) : new Error(message);
      const expected = resolve(setup.project, argumentsFor([setup.recipe.artifact!], vars(name))[0]);
      const path = await realpath(expected).catch(error => {
        if (error.code === "ENOENT") throw invalid("Build did not produce " + expected);
        throw error;
      });
      if (!contained(vars(name).build, path))
        throw invalid("Artifact must belong to this variant's build");
      const size = join(dirname(setup.compiler.executable), "llvm-size");
      const report = await run(name, [size, "--format=sysv", "--radix=10", path], "size");
      try {
        values.get(name)!.push(textBytes(report.out));
      } catch (error) {
        throw invalid(String(error));
      }
    }
  }
  if (setup.objective === "performance") {
    values =
        await timeWorkload(setup, setup.recipe.benchmark!, Array.from(values.keys()), run, vars);
  }
  const mean = (name: string) => {
    const samples = values.get(name)!;
    return samples.reduce((sum, sample) => sum + sample, 0) / samples.length;
  };
  const baseline = mean("control"), candidate = control ? mean("candidate") : baseline;
  const analysis = {
    control: join(directory, "control/compile/analysis"),
    candidate: control ? join(directory, "candidate/compile/analysis") : undefined
  };
  const result = {baseline, candidate, ratio: candidate / baseline, bundle, analysis};
  await writeFile(
      join(directory, "measurement.json"),
      JSON.stringify(
          {...result, benchmarkCpu: setup.benchmarkCpu, samples: Object.fromEntries(values)}, null,
          2));
  return result;
}

export async function timeWorkload(
    setup: Setup, command: string[], variants: string[],
    run: (name: string, argv: string[], label: string) => Promise<{out: string}>,
    vars: (name: string) => {
      project: string;
      build: string
    }) {
  const timer = await benchmarkPrefix(setup);
  // Server workloads time only client requests, excluding setup and state reset.
  const workload = setup.recipe.workload?.name;
  if (workload !== "redis" && workload !== "postgres")
    timer.push(process.execPath, join(lib, "benchmark.ts"));
  const values = new Map(variants.map(name => [name, [] as number[]]));
  // Rotate the first variant and discard one warm-up per build.
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < variants.length; j++) {
      const name = variants[(i + j) % variants.length];
      const argv = argumentsFor(command, vars(name));
      const timing = await run(name, [...timer, ...argv], "benchmark-" + i);
      const seconds = Number(timing.out.trim());
      if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("Invalid workload timing");
      if (i > 0) values.get(name)!.push(seconds);
    }
  }
  return values;
}
