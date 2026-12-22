// This module is also the published run.ts. All imported modules ship beside it.
import {createHash} from "node:crypto";
import {access, chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile} from "node:fs/promises";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

import type {Frontend, ParameterSettings, Plan, Recipe, Toolchain} from "../customization.ts";

import {compileLLVM, incrementalCompiler, targetsFor} from "./incremental.ts";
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
      arg => arg.replace(
          /\{(project|build|compiler|cxx|cargo)\}/g, (token, key: string) => vars[key] ?? token));
}
const configureLLVM = [
  "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release", "-DLLVM_ENABLE_PROJECTS=clang",
  "-DLLVM_TARGETS_TO_BUILD=Native", "-DLLVM_PARALLEL_LINK_JOBS=1"
];
function configuration(frontend?: Frontend) {
  if (frontend?.kind === "triton")
    return [
      "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release", "-DLLVM_TARGETS_TO_BUILD=NVPTX",
      "-DLLVM_INCLUDE_TESTS=OFF", "-DLLVM_PARALLEL_LINK_JOBS=1"
    ];
  return frontend ?
      [
        "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release", "-DLLVM_LINK_LLVM_DYLIB=ON",
        "-DLLVM_PARALLEL_LINK_JOBS=1", "-DLLVM_UNREACHABLE_OPTIMIZE=OFF", "-DLLVM_ENABLE_ASSERTIONS=OFF",
        "-DLLVM_INCLUDE_TESTS=OFF", "-DLLVM_INCLUDE_BENCHMARKS=OFF",
        "-DLLVM_TARGETS_TO_BUILD=AArch64;AMDGPU;ARM;BPF;Hexagon;LoongArch;MSP430;Mips;NVPTX;PowerPC;RISCV;Sparc;SystemZ;WebAssembly;X86",
        "-DLLVM_EXPERIMENTAL_TARGETS_TO_BUILD=AVR;M68k;CSKY;Xtensa",
        "-DLLVM_VERSION_SUFFIX=" + frontend.suffix
      ] :
      configureLLVM;
}
async function buildLLVM(
    source: string, revision: string, work: string, environment: NodeJS.ProcessEnv, patchFile?: string,
    frontend?: Frontend) {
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
      ["cmake", "-S", join(src, "llvm"), "-B", out, ...configuration(frontend)],
      {env: {...process.env, ...environment}, log: join(work, "llvm-configure.log")});
  await compileLLVM(out, environment, join(work, "llvm-build.log"), targetsFor(frontend));
  return join(out, "bin", frontend ? "opt" : "clang");
}

export async function discover(source: string, cache: string, frontend?: Frontend): Promise<Toolchain> {
  source = await realpath(source);
  await access(join(source, "llvm", "CMakeLists.txt"));
  const revision =
      (await command(["git", "-C", source, "rev-parse", "--verify", "HEAD^{commit}"])).out.trim();
  const environment = Object.fromEntries(
      ["CFLAGS", "CXXFLAGS", "LDFLAGS", "SDKROOT"].map(key => [key, process.env[key] ?? ""]));
  for (const [key, fallback] of [["CC", "cc"], ["CXX", "c++"]])
    environment[key] = process.env[key] || (await command(["which", fallback])).out.trim();
  const key = createHash("sha256")
                  .update(JSON.stringify([
                    revision, process.platform, process.arch, configuration(frontend),
                    targetsFor(frontend), environment
                  ]))
                  .digest("hex");
  const entry = join(cache, key), bin = join(entry, "llvm-build/bin", frontend ? "opt" : "clang");
  await mkdir(cache, {recursive: true});
  try {
    await access(bin);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const work = await mkdtemp(join(cache, "build-"));
    console.error("Building baseline LLVM", revision, "in", work);
    try {
      await buildLLVM(source, revision, work, environment, undefined, frontend);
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
    frontend,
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
        throw new Error("Recorded LLVM tool version changed");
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
      patch.trim() ? join(dir, "compiler.diff") : undefined, c.frontend);
}
async function build(
    dir: string, work: string, preparedCompiler?: string, traceFiles: string[] = [],
    compilerOnly = false) {
  const config: Bundle = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
  await mkdir(work);
  const patch = await readFile(join(dir, "compiler.diff"), "utf8");
  const runtime = preparedCompiler ??
      (patch.trim() ? await incrementalCompiler(
                          config.compiler, join(dir, "compiler.diff"), join(work, "llvm-incremental"),
                          join(work, "llvm-build.log")) :
                      undefined);
  const llvmTool = runtime ?? await prepare(config.compiler, dir, work, patch);
  if (runtime) {
    // Keep captured compiler jobs and diagnostic replay anchored to this measured compiler.
    await symlink(dirname(dirname(runtime)), join(work, "llvm-build"), "dir");
  }
  if (compilerOnly) return;
  const project = config.project, build = join(work, "build");
  await mkdir(build);
  const trace = join(work, "invocations.jsonl"), driver = join(work, "driver.json");
  const analysis = join(work, "analysis");
  await mkdir(analysis);
  function flagsFor(local: ParameterSettings = {}, llc = false) {
    const global = Object.entries(config.plan.parameters).filter(([key]) => !Object.hasOwn(local, key));
    return [...global, ...Object.entries(local)]
        .filter(([key]) => key.startsWith("llc:") === llc)
        .flatMap(([key, value]) => Array.isArray(value) ? value : ["-mllvm", `-${key}=${value}`]);
  }
  const fileFlags =
      Object.fromEntries(Object.entries(config.plan.fileParameters ?? {})
                             .map(([file, settings]) => [resolve(project, file), flagsFor(settings)]));
  const fileLlcFlags = Object.fromEntries(
      Object.entries(config.plan.fileParameters ?? {})
          .filter(([, settings]) => Object.keys(settings).some(key => key.startsWith("llc:")))
          .map(([file, settings]) => [resolve(project, file), flagsFor(settings, true)]));
  const filePipelines =
      Object.fromEntries(Object.entries(config.plan.filePipelines ?? {})
                             .map(([file, pipeline]) => [resolve(project, file), pipeline]));
  const frontend = config.compiler.frontend;
  const rust = frontend?.kind === "rustc" ? frontend : undefined;
  const rustDriver = rust && await import("./rust.ts");
  const triton = frontend?.kind === "triton" ? frontend : undefined;
  await writeFile(driver, JSON.stringify({
    ...(triton && {project, version: triton.version}),
    ...(!frontend && {clang: llvmTool}),
    ...(rust && rustDriver &&
        {project, rustc: rust.rustc, library: rustDriver.rustLibrary(llvmTool, rust)}),
    opt: join(dirname(llvmTool), "opt"),
    pipeline: config.plan.pipeline,
    defaults: config.plan.flags,
    flags: flagsFor(),
    llcFlags: flagsFor({}, true),
    fileLlcFlags,
    fileFlags,
    filePipelines,
    traceFiles: [...Object.keys(config.plan.functionTargets ?? {}), ...traceFiles].map(
        file => resolve(project, file)),
    trace,
    analysis
  }));

  if (rust && rustDriver)
    await rustDriver.verifyRustLibrary(rust.rustc, rustDriver.rustLibrary(llvmTool, rust));
  const driverCommands: Record<string, string[]> = triton ?
      {triton: [triton.python, join(dir, "triton_driver.py"), driver]} :
      rust ? {rustc: [process.execPath, join(dir, "rust.ts"), driver]} :
             {
               clang: [process.execPath, join(dir, "driver.ts"), driver, "c"],
               "clang++": [process.execPath, join(dir, "driver.ts"), driver, "c++"]
             };
  for (const [name, argv] of Object.entries(driverCommands)) {
    const file = join(work, name);
    await writeFile(file, "#!/bin/sh\nexec " + argv.map(quote).join(" ") + " \"$@\"\n");
    await chmod(file, 0o755);
  }
  const vars = {
    project,
    build,
    compiler: join(work, Object.keys(driverCommands)[0]),
    ...(rust && {cargo: rust.cargo}),
    cxx: join(work, "clang++")
  };
  for (const [i, argv] of config.recipe.build.entries()) {
    await command(argumentsFor(argv, vars), {
      cwd: project,
      env: {
        ...process.env,
        ...(triton && {PYTHONDONTWRITEBYTECODE: "1", TRITON_CACHE_DIR: join(work, ".triton")}),
        ...(rust && {RUSTC: vars.compiler, CARGO_NET_OFFLINE: "true", CARGO_TARGET_DIR: build}),
        ...(config.compiler.sysroot ? {SDKROOT: config.compiler.sysroot} : {})
      },
      timeout: 3_600_000,
      log: join(work, `build-${i}.log`)
    });
  }
  const invocations = await readFile(trace, "utf8");
  const entries = invocations.trimEnd().split("\n").map(line => JSON.parse(line));
  const applied = new Set(entries.map(entry => entry.tunedFile));
  for (const file of new Set([...Object.keys(fileFlags), ...Object.keys(filePipelines)]))
    if (!applied.has(file)) throw new Error("No compiler invocation applied file settings for " + file);
  const compiled =
      entries.some(entry => entry.input && (entry.tunedFile || entry.pipeline === config.plan.pipeline));
  if (!compiled) throw new Error("No native translation unit compiled by the selected driver");
  if (triton && config.recipe.artifact) {
    const artifact = resolve(project, argumentsFor([config.recipe.artifact], vars)[0]);
    if (!entries.some(entry => entry.output === artifact))
      throw new Error("Triton size requires a cubin produced by this variant's compiler");
  }
  if (rust && !entries.some(entry => entry.input?.startsWith(project + "/")))
    throw new Error("No project crate compiled by the selected rustc");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [option, path, extra, value, ...rest] = process.argv.slice(2);
  const compilerOnly = option === "--compiler-only";
  if ((!compilerOnly && option !== "--work-dir") || !path || rest.length ||
      (extra &&
       (compilerOnly || !["--prepared-compiler", "--trace-files"].includes(extra) || !value)))
    throw new Error("Usage: node run.ts --work-dir NEW_DIRECTORY");
  await build(
      dirname(fileURLToPath(import.meta.url)), resolve(path),
      extra === "--prepared-compiler" ? value : undefined,
      extra === "--trace-files" ? JSON.parse(value) : [], compilerOnly);
}
