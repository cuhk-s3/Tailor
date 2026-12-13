import {relative, isAbsolute, join, dirname, basename} from "node:path";
import {realpath} from "node:fs/promises";

export function contained(base: string, path: string) {
  const rel = relative(base, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../");
}

export async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return join(await canonical(dirname(path)), basename(path));
  }
}
