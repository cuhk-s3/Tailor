import {createHash} from "node:crypto";
import {mkdir, readFile, realpath, writeFile} from "node:fs/promises";
import {join, resolve} from "node:path";

import {invoke} from "../agent/compiler/llvm/process.ts";
import {sandboxed} from "../agent/compiler/llvm/sandbox.ts";
import {contained} from "../agent/paths.ts";

export interface Comparison {
  project: string;
  validation: string;
  command: string[];
  output: string;
  inputs?: string[];
}

interface DifferentialResult {
  status: "passed"|"failed"|"inconclusive";
  cases: number;
  seed?: number;
  reason?: string;
  inputFile?: string;
  controlExit?: number;
  candidateExit?: number|null;
}

const seed = 42;

// Each case depends only on its index, so a faster run extends the same input sequence.
function sample(index: number) {
  const key = seed + "/" + index;
  const length = createHash("sha256").update(key).digest().readUInt16LE() + 1;
  return createHash("shake256", {outputLength: length}).update(key).digest();
}

async function filter(test: Comparison, name: string, signal: AbortSignal) {
  const build = join(test.validation, name, "compile", "build");
  const [binary, ...args] = test.command;
  const path = resolve(build, binary);
  if (!contained(build, await realpath(path)))
    throw new Error("Expected the stdin executable in this variant's build");
  // Only scratch space is writable. The final validation builds remain unchanged.
  const scratch = join(test.output, name);
  await mkdir(scratch, {recursive: true});
  const {argv, env} = await sandboxed([path, ...args], scratch);
  return async (input: Buffer) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const {code} = await invoke(
        argv, {cwd: test.project, env, input, signal, group: true, timeout: 5000}, chunk => {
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
    test: Comparison, budgetMs: number, signal?: AbortSignal): Promise<DifferentialResult> {
  const deadline = AbortSignal.timeout(budgetMs);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const {inputs} = test;
  const result:
      DifferentialResult = {status: "inconclusive", cases: 0, seed: inputs ? undefined : seed};
  let first: Buffer|undefined, varied = false, confirming = false;
  try {
    const control = await filter(test, "control", stop);
    const candidate = await filter(test, "candidate", stop);
    while (!stop.aborted && (!inputs || result.cases < inputs.length)) {
      const input =
          inputs ? await readFile(inputs[result.cases], {signal: stop}) : sample(result.cases);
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
        const evidence = test.output;
        await writeFile(join(evidence, "input.bin"), input);
        await writeFile(join(evidence, "control.stdout"), reference.out);
        await writeFile(join(evidence, "candidate.stdout"), actual.out);
        return {
          ...result,
          status: "failed",
          inputFile: inputs?.[result.cases - 1],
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
  if (inputs && result.cases !== inputs.length)
    return {...result, reason: "Input replay exceeded its time budget"};
  // A command that ignores stdin can otherwise pass every comparison.
  return varied ? {...result, status: "passed"} :
                  {...result, reason: "Insufficient distinct control outputs"};
}
