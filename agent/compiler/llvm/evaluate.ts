import {type Plan, type Setup, type Measurement, Rejected} from "../customization.ts";
import {contained} from "../../paths.ts";
import {copyFile, mkdir, readFile, realpath, writeFile} from "node:fs/promises";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {argumentsFor} from "./build.ts";
import {command, CommandError} from "./process.ts";

const lib = dirname(fileURLToPath(import.meta.url));
export async function isolated(
    argv: string[], root: string, cwd: string, log: string, signal?: AbortSignal, timeout = 300_000) {
  const tmp = join(root, ".tmp");
  await mkdir(tmp, {recursive: true});
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: tmp,
    TMPDIR: tmp,
    TMP: tmp,
    LANG: "C",
    LC_ALL: "C",
    CLANG_MODULE_CACHE_PATH: join(tmp, "modules"),
    xcrun_nocache: "1"
  };
  if (process.env.DEVELOPER_DIR) env.DEVELOPER_DIR = process.env.DEVELOPER_DIR;
  if (process.platform === "darwin") {
    const profile =
        "(version 1)(allow default)(deny network*)(deny file-write*)(deny signal)(allow signal (target children))(allow signal (target self))(allow file-write* (subpath " +
        JSON.stringify(root) + ") (literal \"/dev/null\") (literal \"/dev/zero\"))";
    argv = ["/usr/bin/sandbox-exec", "-p", profile, ...argv];
  } else if (process.platform === "linux") {
    argv = [
      "bwrap", "--die-with-parent", "--unshare-all", "--ro-bind", "/", "/", "--dev", "/dev", "--proc",
      "/proc", "--bind", root, root, "--", ...argv
    ];
  } else
    throw new Error("Build isolation requires macOS or Linux with bubblewrap");
  return command(argv, {cwd, env, log, signal, timeout, group: true});
}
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
  for (const [src, dst] of [
           ["build.ts", "run.ts"], ["driver.ts", "driver.ts"], ["process.ts", "process.ts"]])
    await copyFile(join(lib, src), join(dir, dst));
}

export async function measure(
    setup: Setup, plan: Plan, directory: string, control?: string,
    signal?: AbortSignal): Promise<Measurement> {
  const bundle = join(directory, "bundle");
  await stage(setup, plan, bundle);
  const variants = control ? [["control", control], ["candidate", bundle]] : [["control", bundle]];
  const values = new Map<string, number[]>();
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
    await run(
        name, [process.execPath, join(source, "run.ts"), "--work-dir", join(root, "compile")], "build",
        10_800_000);
    for (const [i, argv] of setup.recipe.tests.entries())
      await run(name, argumentsFor(argv, vars(name)), "test-" + i);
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
    // Interleave executions and rotate the first variant to reduce ordering bias.
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < variants.length; j++) {
        const [name] = variants[(i + j) % variants.length];
        const argv = argumentsFor(setup.recipe.benchmark!, vars(name));
        const timing =
            await run(name, [process.execPath, join(lib, "benchmark.ts"), ...argv], "benchmark-" + i);
        const seconds = Number(timing.out.trim());
        if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("Invalid workload timing");
        if (i > 0) values.get(name)!.push(seconds);
      }
  }
  const median = (name: string) => {
    const a = [...values.get(name)!].sort((x, y) => x - y);
    return a[Math.floor(a.length / 2)];
  };
  const baseline = median("control"), candidate = control ? median("candidate") : baseline;
  const analysis = {
    control: join(directory, "control/compile/analysis"),
    candidate: control ? join(directory, "candidate/compile/analysis") : undefined
  };
  const result = {baseline, candidate, ratio: candidate / baseline, bundle, analysis};
  await writeFile(
      join(directory, "measurement.json"),
      JSON.stringify({...result, samples: Object.fromEntries(values)}, null, 2));
  return result;
}
