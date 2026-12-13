import {join} from "node:path";
import {command} from "../../compiler/llvm/process.ts";

export interface Axis {
  name: string;
  size: number
}
export type Tuner = "grid"|"optuna";
export async function tune(
    tuner: Tuner, axes: Axis[], budget: number, directory: string,
    measure: (indices: number[]) => Promise<number|undefined>, signal?: AbortSignal) {
  const size = axes.reduce((n, axis) => Math.min(Number.MAX_SAFE_INTEGER, n * axis.size), 1);
  const limit = Math.min(size, budget);
  if (tuner === "grid") {
    for (let i = 0; i < limit; i++) {
      let ordinal = i;
      const indices = axes.map(axis => {
        const digit = ordinal % axis.size;
        ordinal = Math.floor(ordinal / axis.size);
        return digit;
      });
      await measure(indices);
    }
    return;
  }
  const args =
      ["--storage", "sqlite:///" + join(directory, "optuna.db"), "--study-name", "customization"];
  const call = (action: string, more: string[] = []) =>
      command(["optuna", action, ...args, ...more], {signal});
  try {
    await call("create-study", ["--direction", "minimize"]);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error("Optuna 4 CLI must be on PATH for the optuna tuner");
    throw e;
  }
  const space = JSON.stringify(Object.fromEntries(axes.map(
      axis =>
          [axis.name,
           {name: "IntDistribution", attributes: {low: 0, high: axis.size - 1, step: 1, log: false}}])));
  const seen = new Map<string, number|undefined>();
  for (let i = 0; i < budget && seen.size < size; i++) {
    const {out} = await call("ask", ["--sampler", "TPESampler", "--search-space", space, "-f", "json"]);
    const {number, params} = JSON.parse(out);
    const point = axes.map(a => params[a.name]);
    if (!Number.isInteger(number) ||
        point.some((v, i) => !Number.isInteger(v) || v < 0 || v >= axes[i].size))
      throw new Error("Optuna returned a point outside the declared search space");
    const key = JSON.stringify(point);
    if (!seen.has(key)) seen.set(key, await measure(point));
    const score = seen.get(key);
    await call("tell", [
      "--trial-number", String(number),
      ...(score === undefined ? ["--state", "pruned"] : ["--values", String(score)])
    ]);
  }
}
