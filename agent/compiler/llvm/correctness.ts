import {createHash} from "node:crypto";
import {mkdir, realpath, writeFile} from "node:fs/promises";
import {join} from "node:path";

import {contained} from "../../paths.ts";
import type {DifferentialResult, Setup} from "../customization.ts";

import {argumentsFor} from "./build.ts";
import {invoke} from "./process.ts";
import {sandboxed} from "./sandbox.ts";

const seed = 42;

// Each case depends only on its index, so a faster run extends the same input sequence.
function sample(index: number) {
  const key = seed + "/" + index;
  const length = createHash("sha256").update(key).digest().readUInt16LE() + 1;
  return createHash("shake256", {outputLength: length}).update(key).digest();
}

async function filter(setup: Setup, directory: string, name: string, signal: AbortSignal) {
  const build = join(directory, name, "compile", "build");
  const args = argumentsFor(setup.recipe.stdin!, {build, project: setup.project});
  if (!contained(build, await realpath(args[0])))
    throw new Error("Expected the stdin executable in this variant's build");
  // Only scratch space is writable. The final validation builds remain unchanged.
  const scratch = join(directory, "correctness", name);
  await mkdir(scratch, {recursive: true});
  const {argv, env} = await sandboxed(args, scratch);
  return async (input: Buffer) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const {code} = await invoke(
        argv, {cwd: setup.project, env, input, signal, group: true, timeout: 5000}, chunk => {
          size += chunk.length;
          if (size <= 16 * 1024 * 1024) chunks.push(chunk);
        });
    if (size > 16 * 1024 * 1024) throw new Error("Filter stdout exceeded 16 MiB");
    return {code, out: Buffer.concat(chunks)};
  };
}

type Observation = {
  code: number|null; out: Buffer
};
function equal(a: Observation, b: Observation) {
  return a.code === b.code && a.out.equals(b.out);
}

export async function checkCorrectness(
    setup: Setup, directory: string, budgetMs: number,
    signal?: AbortSignal): Promise<DifferentialResult> {
  const deadline = AbortSignal.timeout(budgetMs);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const result: DifferentialResult = {status: "inconclusive", cases: 0, seed};
  let first: Buffer|undefined, varied = false, confirming = false;
  try {
    const control = await filter(setup, directory, "control", stop);
    const candidate = await filter(setup, directory, "candidate", stop);
    while (!stop.aborted) {
      const input = sample(result.cases);
      const reference = await control(input);
      if (reference.code !== 0) return {...result, reason: "Control rejected byte input"};
      const actual = await candidate(input);
      const mismatch = !equal(reference, actual);
      if (mismatch || !first) {
        confirming = true;
        if (!equal(reference, await control(input)) || !equal(actual, await candidate(input)))
          return {...result, reason: "Unstable exit status or stdout"};
        confirming = false;
      }
      result.cases++;
      if (mismatch) {
        const evidence = join(directory, "correctness");
        await writeFile(join(evidence, "input.bin"), input);
        await writeFile(join(evidence, "control.stdout"), reference.out);
        await writeFile(join(evidence, "candidate.stdout"), actual.out);
        return {
          ...result,
          status: "failed",
          controlExit: reference.code,
          candidateExit: actual.code
        };
      }
      first ??= reference.out;
      varied ||= !first.equals(reference.out);
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error !== deadline.reason || confirming) return {...result, reason: String(error)};
  }
  signal?.throwIfAborted();
  // A command that ignores stdin can otherwise pass every comparison.
  return varied ? {...result, status: "passed"} :
                  {...result, reason: "Insufficient distinct control outputs"};
}
