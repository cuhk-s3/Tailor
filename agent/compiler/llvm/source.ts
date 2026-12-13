import {mkdtemp, rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {command} from "./process.ts";
import type {Toolchain} from "../customization.ts";

// Compare two actual Git trees so renames, deletes and quoted paths receive the same scope checks.
export async function scopedDiff(
    compiler: Toolchain, parent: string, delta: string,
    allowed: (path: string, createdOrDeleted: boolean) => boolean, signal?: AbortSignal) {
  const source = compiler.snapshot ?? compiler.source;
  if (!source || !compiler.revision) throw new Error("A matching compiler source checkout is required");
  if (!delta.trim() || delta.length > 1_000_000)
    throw new Error("Expected a source diff of at most 1 MB");
  const objects =
      (await command(
           ["git", "-C", source, "rev-parse", "--path-format=absolute", "--git-path", "objects"],
           {signal}))
          .out.trim();
  const dir = await mkdtemp(join(tmpdir(), "compiler-index-"));
  try {
    await command(["git", "init", "--bare", "--quiet", dir], {signal});
    const env = {
      ...process.env,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
      GIT_INDEX_FILE: join(dir, "index")
    };
    const git = (args: string[], input?: string) =>
        command(["git", "--git-dir", dir, ...args], {env, signal, input});
    await git(["read-tree", compiler.revision]);
    const apply = (diff: string) => git(["apply", "--cached", "--whitespace=nowarn", "-"], diff);
    if (parent) await apply(parent);
    const before = (await git(["write-tree"])).out.trim();
    await apply(delta);
    const raw = (await git(["diff", "--cached", "--raw", "--no-renames", "-z", before])).out;
    if (!raw) throw new Error("No source change");
    if (raw.length >= 1_000_000) throw new Error("Too many changed paths");
    const records = raw.split("\0");
    for (let i = 0; i < records.length - 1; i += 2) {
      const header = /^:(100644|000000) (100644|000000) [0-9a-f]+ [0-9a-f]+ ([AMD])$/.exec(records[i]);
      const path = records[i + 1];
      if (!header || !allowed(path, header[3] !== "M"))
        throw new Error("Outside selected source scope: " + path);
    }
    const diff = (await git([
                   "diff", "--cached", "--no-renames", "--no-ext-diff", "--no-textconv", "--binary",
                   compiler.revision
                 ])).out;
    if (diff.length > 1_000_000 || /^GIT binary patch$/m.test(diff))
      throw new Error("Expected a text source change of at most 1 MB");
    return diff;
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}
