// This module is also the published run.ts. All imported modules ship beside it.
import {chmod, mkdir, readFile, realpath, writeFile} from "node:fs/promises";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import type {Plan, Recipe, Toolchain} from "../customization.ts";
import {command} from "./process.ts";

export interface Bundle {
  project: string;
  recipe: Recipe;
  objective: string;
  compiler: Toolchain;
  plan: Omit<Plan, "patch">
}
export function quote(arg: string) {
  return "'" + arg.replaceAll("'", "'\\''") + "'";
}
export function argumentsFor(argv: string[], vars: Record<string, string>) {
  return argv.map(
      arg =>
          arg.replace(/\{(project|build|compiler|cxx)\}/g, (token, key: string) => vars[key] ?? token));
}
export async function discover(source?: string): Promise<Toolchain> {
  const clang = await realpath((await command(["which", "clang"])).out.trim());
  const version = (await command([clang, "--version"])).out.trim();
  return {
    executable: clang,
    version,
    revision: version.match(/\b[a-f0-9]{40}\b/)?.[0],
    source,
    sysroot: process.env.SDKROOT ||
        (process.platform === "darwin" ? (await command(["xcrun", "--show-sdk-path"])).out.trim() :
                                         undefined)
  };
}
async function prepare(c: Toolchain, dir: string, work: string, patch: string) {
  if (!patch.trim()) {
    if ((await command([c.executable, "--version"])).out.trim() !== c.version)
      throw new Error("Clang version changed");
    return c.executable;
  }
  if (!c.source || !c.revision) throw new Error("Patched compiler requires a pinned source checkout");
  const src = join(work, "llvm-src"), out = join(work, "llvm-build");
  await command(["git", "clone", "--local", "--no-hardlinks", "--no-checkout", c.source, src]);
  await command(["git", "checkout", "--detach", c.revision], {cwd: src});
  await command(["git", "apply", join(dir, "compiler.diff")], {cwd: src});
  await command([
    "cmake", "-S", join(src, "llvm"), "-B", out, "-DCMAKE_BUILD_TYPE=Release",
    "-DLLVM_ENABLE_PROJECTS=clang"
  ]);
  await command(
      ["cmake", "--build", out, "--target", "clang", "clang-resource-headers", "opt", "--parallel", "2"],
      {timeout: 7_200_000, log: join(work, "llvm-build.log")});
  return join(out, "bin", "clang");
}
async function build(dir: string, work: string) {
  const config: Bundle = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
  await mkdir(work);
  const clang =
      await prepare(config.compiler, dir, work, await readFile(join(dir, "compiler.diff"), "utf8"));
  const project = config.project, build = join(work, "build");
  await mkdir(build);
  const trace = join(work, "invocations.jsonl"), driver = join(work, "driver.json");
  const analysis = join(work, "analysis");
  await mkdir(analysis);
  const flags = [
    ...config.plan.flags,
    ...Object.entries(config.plan.parameters)
        .flatMap(([k, v]) => Array.isArray(v) ? v : ["-mllvm", `-${k}=${v}`])
  ];
  await writeFile(driver, JSON.stringify({
    clang,
    opt: join(dirname(clang), "opt"),
    pipeline: config.plan.pipeline,
    flags,
    trace,
    analysis
  }));
  for (const [name, language] of [["clang", "c"], ["clang++", "c++"]]) {
    const file = join(work, name);
    await writeFile(
        file,
        "#!/bin/sh\nexec " +
            [process.execPath, join(dir, "driver.ts"), driver, language].map(quote).join(" ") +
            " \"$@\"\n");
    await chmod(file, 0o755);
  }
  const vars = {project, build, compiler: join(work, "clang"), cxx: join(work, "clang++")};
  for (const [i, argv] of config.recipe.build.entries()) {
    await command(argumentsFor(argv, vars), {
      cwd: project,
      env: {...process.env, ...(config.compiler.sysroot ? {SDKROOT: config.compiler.sysroot} : {})},
      timeout: 3_600_000,
      log: join(work, `build-${i}.log`)
    });
  }
  const invocations = await readFile(trace, "utf8");
  const compiled = invocations.trimEnd().split("\n").some(line => {
    const entry = JSON.parse(line);
    return entry.input && entry.pipeline === config.plan.pipeline;
  });
  if (!compiled) throw new Error("No native translation unit compiled by the selected driver");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [option, path] = process.argv.slice(2);
  if (option !== "--work-dir" || !path) throw new Error("Usage: node run.ts --work-dir NEW_DIRECTORY");
  await build(dirname(fileURLToPath(import.meta.url)), resolve(path));
}
