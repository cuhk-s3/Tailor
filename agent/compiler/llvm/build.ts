// This module is also the published run.ts. All imported modules ship beside it.
import {access, chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {compileLLVM, incrementalCompiler, llvmTargets} from "./incremental.ts";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import type {ParameterSettings, Plan, Recipe, Toolchain} from "../customization.ts";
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
const configureLLVM = [
  "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release", "-DLLVM_ENABLE_PROJECTS=clang",
  "-DLLVM_TARGETS_TO_BUILD=Native", "-DLLVM_PARALLEL_LINK_JOBS=1"
];
async function buildLLVM(
    source: string, revision: string, work: string, environment: NodeJS.ProcessEnv, patchFile?: string) {
  const src = join(work, "llvm-src"), out = join(work, "llvm-build");
  const objects = (await command([
                    "git", "-C", source, "rev-parse", "--path-format=absolute", "--git-path", "objects"
                  ])).out.trim();
  await command(["git", "init", "-q", src]);
  await writeFile(join(src, ".git/objects/info/alternates"), objects + "\n");
  await writeFile(join(src, ".git/shallow"), revision + "\n");
  await command(["git", "checkout", "--detach", revision], {cwd: src});
  if (patchFile) await command(["git", "apply", patchFile], {cwd: src});
  await command(
      ["cmake", "-S", join(src, "llvm"), "-B", out, ...configureLLVM],
      {env: {...process.env, ...environment}, log: join(work, "llvm-configure.log")});
  await compileLLVM(out, environment, join(work, "llvm-build.log"));
  return join(out, "bin", "clang");
}

export async function discover(source: string, cache: string): Promise<Toolchain> {
  source = await realpath(source);
  await access(join(source, "llvm", "CMakeLists.txt"));
  const revision =
      (await command(["git", "-C", source, "rev-parse", "--verify", "HEAD^{commit}"])).out.trim();
  const environment = Object.fromEntries(
      ["CFLAGS", "CXXFLAGS", "LDFLAGS", "SDKROOT"].map(key => [key, process.env[key] ?? ""]));
  for (const [key, fallback] of [["CC", "cc"], ["CXX", "c++"]])
    environment[key] = process.env[key] || (await command(["which", fallback])).out.trim();
  const key =
      createHash("sha256")
          .update(JSON.stringify(
              [revision, process.platform, process.arch, configureLLVM, llvmTargets, environment]))
          .digest("hex");
  const entry = join(cache, key), bin = join(entry, "llvm-build/bin/clang");
  await mkdir(cache, {recursive: true});
  try {
    await access(bin);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const work = await mkdtemp(join(cache, "build-"));
    console.error("Building baseline LLVM", revision, "in", work);
    try {
      await buildLLVM(source, revision, work, environment);
      // Publish only complete builds; CMake and the tools retain their original absolute paths.
      await symlink(work, entry, "dir");
    } catch (error) {
      await rm(work, {recursive: true, force: true});
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const executable = await realpath(bin);
  const version = (await command([executable, "--version"])).out.trim();
  return {
    executable,
    version,
    revision,
    source,
    environment,
    snapshot: await realpath(join(entry, "llvm-src")),
    sysroot: process.env.SDKROOT ||
        (process.platform === "darwin" ? (await command(["xcrun", "--show-sdk-path"])).out.trim() :
                                         undefined)
  };
}
async function prepare(c: Toolchain, dir: string, work: string, patch: string) {
  if (!patch.trim()) {
    try {
      if ((await command([c.executable, "--version"])).out.trim() !== c.version)
        throw new Error("Clang version changed");
      return c.executable;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !c.snapshot) throw error;
    }
  }
  if (!c.source || !c.revision) throw new Error("Expected a pinned LLVM source checkout");
  const source =
      c.snapshot && await access(c.snapshot).then(() => true, () => false) ? c.snapshot : c.source;
  return buildLLVM(
      source, c.revision, work, c.environment ?? {},
      patch.trim() ? join(dir, "compiler.diff") : undefined);
}
async function build(dir: string, work: string, preparedCompiler?: string, traceFiles: string[] = []) {
  const config: Bundle = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
  await mkdir(work);
  const patch = await readFile(join(dir, "compiler.diff"), "utf8");
  const runtime = preparedCompiler ??
      (patch.trim() ? await incrementalCompiler(
                          config.compiler, join(dir, "compiler.diff"), join(work, "llvm-incremental"),
                          join(work, "llvm-build.log")) :
                      undefined);
  const clang = runtime ?? await prepare(config.compiler, dir, work, patch);
  if (runtime) {
    // Keep captured compiler jobs and diagnostic replay anchored to this measured compiler.
    await symlink(dirname(dirname(runtime)), join(work, "llvm-build"), "dir");
  }
  const project = config.project, build = join(work, "build");
  await mkdir(build);
  const trace = join(work, "invocations.jsonl"), driver = join(work, "driver.json");
  const analysis = join(work, "analysis");
  await mkdir(analysis);
  function flagsFor(local: ParameterSettings = {}) {
    const global = Object.entries(config.plan.parameters).filter(([key]) => !Object.hasOwn(local, key));
    return [...global, ...Object.entries(local)].flatMap(
        ([key, value]) => Array.isArray(value) ? value : ["-mllvm", `-${key}=${value}`]);
  }
  const fileFlags =
      Object.fromEntries(Object.entries(config.plan.fileParameters ?? {})
                             .map(([file, settings]) => [resolve(project, file), flagsFor(settings)]));
  const filePipelines =
      Object.fromEntries(Object.entries(config.plan.filePipelines ?? {})
                             .map(([file, pipeline]) => [resolve(project, file), pipeline]));
  await writeFile(driver, JSON.stringify({
    clang,
    opt: join(dirname(clang), "opt"),
    pipeline: config.plan.pipeline,
    defaults: config.plan.flags,
    flags: flagsFor(),
    fileFlags,
    filePipelines,
    traceFiles: [...Object.keys(config.plan.functionTargets ?? {}), ...traceFiles].map(
        file => resolve(project, file)),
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
  const entries = invocations.trimEnd().split("\n").map(line => JSON.parse(line));
  const applied = new Set(entries.map(entry => entry.tunedFile));
  for (const file of new Set([...Object.keys(fileFlags), ...Object.keys(filePipelines)]))
    if (!applied.has(file)) throw new Error("No native object compiled with file settings for " + file);
  const compiled =
      entries.some(entry => entry.input && (entry.tunedFile || entry.pipeline === config.plan.pipeline));
  if (!compiled) throw new Error("No native translation unit compiled by the selected driver");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [option, path, extra, value, ...rest] = process.argv.slice(2);
  if (option !== "--work-dir" || !path || rest.length ||
      (extra && (!["--prepared-compiler", "--trace-files"].includes(extra) || !value)))
    throw new Error("Usage: node run.ts --work-dir NEW_DIRECTORY");
  await build(
      dirname(fileURLToPath(import.meta.url)), resolve(path),
      extra === "--prepared-compiler" ? value : undefined,
      extra === "--trace-files" ? JSON.parse(value) : []);
}
