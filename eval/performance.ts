import {constants, cp, mkdir, rm} from "node:fs/promises";
import {join} from "node:path";

import type {Setup} from "../agent/compiler/customization.ts";
import {timeWorkload} from "../agent/compiler/llvm/evaluate.ts";
import {isolated} from "../agent/compiler/llvm/sandbox.ts";

function score(baseline: number, measured: number) {
  return {baseline, measured, ratio: measured / baseline, speedup: baseline / measured};
}

async function measure(
    setup: Setup, directory: string, output: string, command: string[], signal?: AbortSignal) {
  const variants = ["control", "candidate"];
  const root = (name: string) => join(output, name);
  const vars = (name: string) => ({project: setup.project, build: join(root(name), "build")});
  // Some benchmark recipes write inside {build}. Preserve the measured pair for later evaluations.
  try {
    for (const name of variants) {
      await mkdir(root(name), {recursive: true});
      await cp(
          join(directory, name, "compile/build"), vars(name).build,
          {recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE});
    }
    const values = await timeWorkload(
        setup, command, variants,
        (name, argv, label) => isolated(
            argv, root(name), setup.project, join(output, name + "-" + label + ".log"), signal),
        vars);
    const mean = (name: string) => {
      const times = values.get(name)!;
      return times.reduce((a, b) => a + b, 0) / times.length;
    };
    return {
      ...score(mean("control"), mean("candidate")),
      command,
      samples: Object.fromEntries(values)
    };
  } finally {
    for (const name of variants) await rm(root(name), {recursive: true, force: true});
  }
}

export async function evaluatePerformance(
    setup: Setup, directory: string, output: string, extra: unknown, signal?: AbortSignal) {
  if (setup.objective !== "performance" || !setup.recipe.benchmark?.length)
    throw new Error("Expected a delivered performance benchmark");
  if (extra !== undefined &&
      (!Array.isArray(extra) || !extra.length ||
       !extra.every(arg => typeof arg === "string" && arg.length)))
    throw new Error("Expected a held-out benchmark command as a JSON argument array");
  const search =
      await measure(setup, directory, join(output, "search"), setup.recipe.benchmark, signal);
  const heldout =
      extra ? await measure(setup, directory, join(output, "heldout"), extra, signal) : undefined;
  const full = heldout ?
      score(search.baseline + heldout.baseline, search.measured + heldout.measured) :
      undefined;
  return {benchmarkCpu: setup.benchmarkCpu, search, heldout, full};
}
