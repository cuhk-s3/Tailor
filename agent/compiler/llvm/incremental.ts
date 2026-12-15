import {createHash} from "node:crypto";
import {access, copyFile, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile} from "node:fs/promises";
import {availableParallelism, totalmem} from "node:os";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

import type {Frontend, Toolchain} from "../customization.ts";

import {command} from "./process.ts";
import {isolated} from "./sandbox.ts";

export const llvmTargets =
    ["clang", "clang-resource-headers", "opt", "llc", "llvm-size", "llvm-nm", "llvm-objdump"];

export function targetsFor(frontend?: Frontend) {
  if (!frontend) return llvmTargets;
  return [frontend.kind === "rustc" ? "LLVM" : "llc", "opt", "llvm-size", "llvm-nm", "llvm-objdump"];
}

export async function compileLLVM(
    out: string, environment: NodeJS.ProcessEnv, log: string, targets = llvmTargets) {
  const jobs = process.env.CMAKE_BUILD_PARALLEL_LEVEL ??
      String(Math.max(1, Math.min(availableParallelism(), Math.floor(totalmem() / (3 * 1024 ** 3)))));
  await command(
      ["cmake", "--build", out, "--parallel", jobs, "--target", ...targets],
      {env: {...process.env, ...environment}, timeout: 7_200_000, log});
}

async function exists(path: string) {
  return access(path).then(() => true, error => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

async function worker(seed: string, revision: string, patch: string, output: string) {
  const src = join(seed, "llvm-src"), out = join(seed, "llvm-build");
  const git = (args: string[], env?: NodeJS.ProcessEnv) => command(["git", "-C", src, ...args], {env});
  const index = {...process.env, GIT_INDEX_FILE: join(output, "target.index")};
  await git(["read-tree", revision], index);
  await git(["apply", "--cached", patch], index);
  const target = (await git(["write-tree"], index)).out.trim();
  // A copied Git index has stale inode metadata. Apply the tree delta so unchanged sources keep
  // their original timestamps even on the first build.
  const current = (await git(["write-tree"])).out.trim();
  if (current !== target) {
    const delta = join(output, "transition.diff");
    await git(["diff", "--binary", "--no-renames", "--no-ext-diff", "--output", delta, current, target]);
    await git(["apply", "--whitespace=nowarn", delta]);
    await git(["read-tree", target]);
    await rm(delta);
  }
  await rm(index.GIT_INDEX_FILE);
  await compileLLVM(
      out, JSON.parse(await readFile(join(output, "environment.json"), "utf8")),
      join(output, "ninja.log"), JSON.parse(await readFile(join(output, "targets.json"), "utf8")));
  const copy = (path: string) =>
      cp(join(out, path), join(output, path), {recursive: true, verbatimSymlinks: true});
  await copy("bin");
  if (await exists(join(out, "lib"))) {
    await mkdir(join(output, "lib"), {recursive: true});
    for (const name of await readdir(join(out, "lib")))
      if (name === "clang" || /\.(?:dylib|so)(?:\.|$)/.test(name)) await copy(join("lib", name));
  }
}

// CMake records absolute paths and Ninja hashes the commands that use them. Present the private
// build tree under the baseline's paths inside the compiler-build sandbox.
export async function incrementalCompiler(
    c: Toolchain, patch: string, workspace: string, log: string, signal?: AbortSignal) {
  if (process.platform !== "linux" || !c.snapshot || !c.revision) return;
  const seed = dirname(c.snapshot);
  if (!await exists(join(seed, "llvm-build/build.ninja"))) return;
  const key = createHash("sha256").update(await readFile(patch)).digest("hex");
  const runtime = join(workspace, key), clang = join(runtime, "bin", c.frontend ? "opt" : "clang");
  if (await exists(clang)) {
    await writeFile(log, "Reused compiled LLVM patch " + key + "\n");
    return clang;
  }
  await mkdir(workspace, {recursive: true});
  const scratch = await mkdtemp(join(workspace, "pending-"));
  const state = join(workspace, "state"), dirty = join(workspace, "building");
  try {
    // A killed compiler may have left partially written outputs. Reseed from the immutable baseline.
    if (await exists(dirty)) await rm(state, {recursive: true, force: true});
    await writeFile(dirty, key);
    if (!await exists(state))
      await command(["cp", "-a", "--reflink=auto", seed, state], {signal, timeout: 600_000});
    const mounts = ["--bind", state, seed];
    await writeFile(join(scratch, "targets.json"), JSON.stringify(targetsFor(c.frontend)));
    await writeFile(join(scratch, "environment.json"), JSON.stringify(c.environment ?? {}));
    try {
      await isolated(
          [process.execPath, fileURLToPath(import.meta.url), seed, c.revision, patch, scratch], scratch,
          scratch, log, signal, 10_800_000, mounts);
    } finally {
      const ninjaLog = join(scratch, "ninja.log");
      if (await exists(ninjaLog)) await copyFile(ninjaLog, log);
    }
    await rename(scratch, runtime);
    await rm(dirty);
    return clang;
  } finally {
    await rm(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [seed, revision, patch, output] = process.argv.slice(2);
  await worker(seed, revision, patch, output);
}
