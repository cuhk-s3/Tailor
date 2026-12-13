import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {command} from "../../compiler/llvm/process.ts";

export interface Axis {
  name: string;
  size: number
}
export type Tuner = "grid"|"optuna";
export const minimumSearch = 15;
export function searchSize(axes: Axis[], budget: number) {
  if (!Number.isSafeInteger(budget) || budget < minimumSearch || budget > 64)
    throw new Error("Automatic search requires a budget between 15 and 64");
  const size = axes.reduce((n, axis) => Math.min(Number.MAX_SAFE_INTEGER, n * axis.size), 1);
  if (size < minimumSearch)
    throw new Error("Broaden the search space to at least 15 distinct configurations");
  return Math.min(size, budget);
}
export function* gridPoints(axes: Axis[], limit: number) {
  for (let ordinal = 0; ordinal < limit; ordinal++) {
    let rest = ordinal;
    yield axes.map(axis => {
      const digit = rest % axis.size;
      rest = Math.floor(rest / axis.size);
      return digit;
    });
  }
}
export async function tune(
    tuner: Tuner, axes: Axis[], budget: number, directory: string,
    measure: (indices: number[]) => Promise<number|undefined>, signal?: AbortSignal,
    pipelines?: {key(point: number[]): string; reserve: Map<string, number[]>}) {
  const limit = Math.min(searchSize(axes, budget), pipelines?.reserve.size ?? budget);
  if (tuner === "grid") {
    for (const point of pipelines?.reserve.values() ?? gridPoints(axes, limit)) await measure(point);
    return;
  }
  const helper = fileURLToPath(new URL("./study.py", import.meta.url));
  const call = (request: object) => command(
      ["python3", helper, join(directory, "optuna.db")], {signal, input: JSON.stringify(request)});
  const measured = new Set<string>();
  const remaining = new Map(pipelines?.reserve);
  for (let i = 0; i < limit; i++) {
    const {out} = await call({axes});
    let {number, point} = JSON.parse(out);
    if (pipelines) {
      let key = pipelines.key(point);
      if (measured.has(key)) {
        const fallback = remaining.values().next().value!;
        const replacement = await call({axes, replace: number, point: fallback});
        ({number, point} = JSON.parse(replacement.out));
        key = pipelines.key(point);
      }
      measured.add(key);
      remaining.delete(key);
    }
    const score = await measure(point);
    await call({number, score: score ?? null});
  }
}
