// This driver is copied beside run.ts for standalone bundle replay.
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {realpath} from "node:fs/promises";
import {basename, dirname, join, resolve, sep} from "node:path";
import {pathToFileURL} from "node:url";

import type {Frontend} from "../customization.ts";

import {command} from "./process.ts";

export function rustLibrary(tool: string, rust: Extract<Frontend, {kind: "rustc"}>) {
  return join(dirname(dirname(tool)), "lib", rust.library);
}

// The glibc loader's --preload applies to rustc alone. Its linker and build scripts
// must resolve their own LLVM dependencies against the distribution they came from.
export const rustLoader = "/lib64/ld-linux-x86-64.so.2";
export async function verifyRustLibrary(rustc: string, path: string) {
  const library = await realpath(path);
  const loaded = await command([rustLoader, "--preload", library, "--list", rustc]);
  const libraries =
      loaded.out.split("\n").filter(line => /(?:^|\/)libLLVM[^/]*\s+\(0x/.test(line.trim()));
  if (libraries.length !== 1 || !libraries[0].trim().startsWith(library + " ("))
    throw new Error("rustc did not load the selected LLVM library: " + library);
}

interface RustDriver {
  rustc: string;
  library: string;
  project: string;
  trace: string;
  analysis: string;
  defaults: string[];
  flags: string[];
  fileFlags: Record<string, string[]>;
  filePipelines: Record<string, string|null>;
  pipeline?: string;
}

export function rustFlags(args: string[]) {
  const result: string[] = [];
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] !== "-mllvm" || !args[i + 1] || /\s/.test(args[i + 1]))
      throw new Error("Expected one LLVM option per rustc LLVM argument");
    result.push("-Cllvm-args=" + args[i + 1]);
  }
  return result;
}

function drive() {
  const [file, ...args] = process.argv.slice(2);
  const config: RustDriver = JSON.parse(readFileSync(file, "utf8"));
  const root = args.find(arg => !arg.startsWith("-") && arg.endsWith(".rs"));
  const argValue = (option: string) =>
      args.find(a => a.startsWith(option + "="))?.slice(option.length + 1) ??
      (args.includes(option) ? args[args.indexOf(option) + 1] : undefined);
  const emit = argValue("--emit") ?? "link";
  const codegen = root && !args.some(a => a === "--print" || a.startsWith("--print=")) &&
      emit.split(",").some(e => ["link", "obj"].includes(e.split("=")[0]));
  const source = codegen ? resolve(root!) : undefined;
  const crate = argValue("--crate-name") ?? (source ? basename(source, ".rs").replaceAll("-", "_") : "");

  const target = source && !crate.startsWith("build_script_") &&
      !argValue("--crate-type")?.split(",").includes("proc-macro");
  const tuned =
      target && (Object.hasOwn(config.fileFlags, source) || Object.hasOwn(config.filePipelines, source));
  const pipeline = target && Object.hasOwn(config.filePipelines, source) ? config.filePipelines[source] :
                                                                           config.pipeline;
  const unit = target && source.startsWith(config.project + sep) ?
      mkdtempSync(join(config.analysis, "unit-")) :
      undefined;
  let env = process.env;
  if (unit) {
    if (!argValue("--crate-name")) args.push("--crate-name", crate);
    const bootstrap = env.RUSTC_BOOTSTRAP;
    if (bootstrap !== "1" && !bootstrap?.split(",").includes(crate)) {
      // Stable rustc gates file output behind -Z. Keep source feature gates closed.
      env = {...env, RUSTC_BOOTSTRAP: crate};
      args.push("-Zallow-features=");
    }
    args.push("-Cremark=all", "-Zremark-dir=" + unit);
  }
  if (target) {
    args.push(...config.defaults, ...rustFlags(config.fileFlags[source] ?? config.flags));
    if (pipeline) args.push("-Cno-prepopulate-passes", "-Cpasses=" + pipeline);
  }
  // Cargo lends rustc its jobserver pipe across exec. Preserve both inherited descriptors.
  const stdio: ("inherit"|number|null)[] = ["inherit", "inherit", "inherit"];
  const jobserver = /--jobserver-(?:auth|fds)=(\d+),(\d+)/.exec(process.env.CARGO_MAKEFLAGS ?? "");
  if (jobserver) {
    for (const fd of jobserver.slice(1).map(Number)) {
      while (stdio.length <= fd) stdio.push(null);
      stdio[fd] = fd;
    }
  }
  const child =
      spawnSync(rustLoader, ["--preload", config.library, config.rustc, ...args], {stdio, env});
  if (child.error || child.status !== 0) {
    if (unit) rmSync(unit, {recursive: true, force: true});
    if (child.error) throw child.error;
    process.exit(child.status ?? 1);
  }
  if (!target) return;
  appendFileSync(config.trace, JSON.stringify({
    input: source,
    crate,
    argv: args,
    library: config.library,
    tunedFile: tuned ? source : undefined,
    pipeline
  }) + "\n");
  if (unit) {
    const digest = createHash("sha256").update(readFileSync(source)).digest("hex");
    const option = (name: string) => args.findLast(arg => arg.replace(/^-C/, "").startsWith(name + "="))
                                         ?.split("=")
                                         .slice(1)
                                         .join("=");
    const target = argValue("--target") ?? "x86_64-unknown-linux-gnu";
    writeFileSync(join(unit, "unit.json"), JSON.stringify({
      source,
      digest,
      target,
      crate,
      cpu: option("target-cpu") ?? "",
      features: option("target-feature")?.split(",") ?? [],
      pipeline: pipeline ?? "rustc"
    }));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) drive();
