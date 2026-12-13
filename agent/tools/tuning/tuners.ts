import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {command} from "../../compiler/llvm/process.ts";

export interface Axis {
  name: string;
  size: number
}
export type Tuner = "grid"|"optuna";
export interface Pipelines {
  key(point: number[]): string;
  points(): Generator<number[]>;
}

function* gridPoints(axes: Axis[]) {
  const point = axes.map(() => 0);
  while (true) {
    yield [...point];
    let i = 0;
    for (; i < axes.length; i++) {
      point[i]++;
      if (point[i] < axes[i].size) break;
      point[i] = 0;
    }
    if (i === axes.length) return;
  }
}

export async function tune(
    tuner: Tuner, axes: Axis[], budget: number|undefined, directory: string,
    measure: (indices: number[]) => Promise<number|undefined>, signal?: AbortSignal,
    pipelines?: Pipelines) {
  if (axes.some(axis => !Number.isSafeInteger(axis.size) || axis.size < 1))
    throw new Error("Each search axis must have a positive, exactly representable size");
  const points = pipelines?.points() ?? gridPoints(axes);
  const seen = new Set<string>();
  if (tuner === "grid") {
    for (const point of points) {
      signal?.throwIfAborted();
      if (pipelines) {
        const key = pipelines.key(point);
        if (seen.has(key)) continue;
        seen.add(key);
      }
      await measure(point);
    }
    return;
  }
  if (budget === undefined || !Number.isSafeInteger(budget) || budget < 1)
    throw new Error("Optuna requires a positive integer budget");
  const helper = fileURLToPath(new URL("./study.py", import.meta.url));
  const call = (request: object) => command(
      ["python3", helper, join(directory, "optuna.db")], {signal, input: JSON.stringify(request)});
  const key = pipelines?.key ?? ((point: number[]) => JSON.stringify(point));
  // Keep one unseen grid point in reserve so duplicate TPE proposals can be replaced even
  // when many positions render the same pipeline. Exhaustion also ends a short study.
  let fallback = points.next();
  while (seen.size < budget && !fallback.done) {
    signal?.throwIfAborted();
    const {out} = await call({axes});
    let {number, point} = JSON.parse(out);
    if (seen.has(key(point))) {
      const replacement = await call({axes, replace: number, point: fallback.value});
      ({number, point} = JSON.parse(replacement.out));
    }
    seen.add(key(point));
    const score = await measure(point);
    await call({number, score: score ?? null});
    if (seen.size < budget)
      while (!fallback.done && seen.has(key(fallback.value))) fallback = points.next();
  }
  if (seen.size <= 10)
    return `Optuna evaluated ${
        seen.size} trial(s). TPE uses its first 10 trials for startup sampling; adaptive sampling starts at trial 11.`;
}
