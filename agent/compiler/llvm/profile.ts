import {constants} from "node:fs";
import {access, cp, mkdtemp, readFile, realpath, rm} from "node:fs/promises";
import {basename, dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

import {contained} from "../../paths.ts";
import type {Profile, SymbolWeight} from "../../profile.ts";
import type {Setup} from "../customization.ts";

import {argumentsFor} from "./build.ts";
import {isolated} from "./sandbox.ts";

export function perfSymbols(report: string): SymbolWeight[] {
  const rows: SymbolWeight[] = [];
  for (const line of report.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const match = /^\s*[\d.]+%?\s*\|\s*(\d+)\s*\|([^|]+)\|\s*(?:\[.\]\s+)?(.+?)\s*$/.exec(line);
    if (!match) throw new Error("Unexpected perf report row: " + line.slice(0, 160));
    if (+match[1]) rows.push({image: match[2].trim(), symbol: match[3], value: +match[1]});
  }
  return rows;
}

export function textSymbols(report: string, artifact: string): SymbolWeight[] {
  const rows: SymbolWeight[] = [];
  for (const line of report.split("\n")) {
    const match = /^(.*?): (.+) [TtWw] \d+ (\d+)\s*$/.exec(line);
    if (match && +match[3])
      rows.push({
        image: basename(artifact) + match[1].slice(artifact.length),
        symbol: match[2],
        value: +match[3]
      });
  }
  return rows;
}

export async function collectProfile(
    setup: Setup, analysisDirectory: string, signal?: AbortSignal): Promise<Profile> {
  const performance = setup.objective === "performance";
  const source = performance ? setup.recipe.benchmark! : [setup.recipe.artifact!];
  const metric = performance ? "cpu-samples" : "text-symbol-bytes";
  const compile = dirname(analysisDirectory), build = join(compile, "build");
  const root = await mkdtemp(join(compile, "profile-"));
  const vars = {project: setup.project, build};
  const metadata =
      {metric, source, project: setup.project, compilerRevision: setup.compiler.revision} as const;
  // Save complete reports separately from the bounded process transcript.
  async function report(argv: string[], mounts: string[] = []) {
    const path = join(root, "symbols.txt");
    await isolated(
        ["sh", "-c", "exec \"$@\" > \"$0\"", path, ...argv], root, setup.project,
        join(root, "report.log"), signal, undefined, mounts);
    return readFile(path, "utf8");
  }
  try {
    let rows;
    if (performance) {
      if (process.platform !== "linux") throw new Error("Automatic CPU sampling requires Linux perf");
      const local = fileURLToPath(new URL("../../../.deps/perf/bin/perf", import.meta.url));
      const perf = await access(local, constants.X_OK).then(() => local, () => "perf");
      await isolated([perf, "version"], root, setup.project, join(root, "perf.log"), signal);
      // Preserve build paths and isolate workload writes from the measured build.
      const copy = join(root, "build");
      await cp(
          build, copy, {recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE});
      const mounts = ["--bind", copy, build], data = join(root, "perf.data");
      await isolated(
          [
            perf, "record", "-e", "cpu-clock:u", "-F", "997", "-o", data, "--",
            ...argumentsFor(source, vars)
          ],
          root, setup.project, join(root, "record.log"), signal, undefined, mounts);
      rows = perfSymbols(await report(
          [
            perf, "report", "-i", data, "--stdio", "--no-children", "--no-demangle", "--percent-limit",
            "0", "--fields", "overhead,sample,dso,symbol", "-t", "|"
          ],
          mounts));
    } else {
      const artifact = await realpath(resolve(setup.project, argumentsFor(source, vars)[0]));
      if (!contained(build, artifact)) throw new Error("Artifact escapes the measured build");
      const nm = join(dirname(setup.compiler.executable), "llvm-nm");
      rows = textSymbols(
          await report([
            nm, "--format=posix", "--print-file-name", "--print-size", "--defined-only", "--radix=d",
            artifact
          ]),
          artifact);
    }
    if (!rows.length)
      throw new Error(performance ? "No CPU samples recorded" : "No sized text symbols in artifact");
    return {...metadata, rows};
  } catch (error) {
    signal?.throwIfAborted();
    return {...metadata, rows: [], issue: error instanceof Error ? error.message : String(error)};
  } finally {
    if (performance) await rm(join(root, "build"), {recursive: true, force: true});
  }
}
