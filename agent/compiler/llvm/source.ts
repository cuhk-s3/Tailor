import {checkFunctionEdit} from "./function-scope.ts";
import {mkdtemp, rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {command, CommandError} from "./process.ts";
import type {Toolchain} from "../customization.ts";

// Repair only coordinates of text edits with a unique, exact preimage in the parent.
async function repairHeaders(diff: string, readParent: (file: string) => Promise<string|undefined>) {
  const lines = diff.split("\n");
  let cursor = lines.findIndex(line => line.startsWith("--- a/"));
  const file = lines[cursor]?.slice(6);
  if (!file || lines[cursor + 1] !== "+++ b/" + file) return;
  const source = await readParent(file);
  if (source === undefined) return;
  const text = "\n" + source;
  let shift = 0, previousEnd = 0;
  cursor += 2;
  while (cursor < lines.length - 1) {
    const header = cursor++;
    const hunk = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@(.*)$/.exec(lines[header]);
    if (!hunk) return;
    const old: string[] = [];
    let newCount = 0;
    while (cursor < lines.length && !lines[cursor].startsWith("@@ ")) {
      const line = lines[cursor++];
      if (!line && cursor === lines.length) break;
      if (!/^[ +\-]/.test(line) || (line.startsWith("--- ") && lines[cursor]?.startsWith("+++ ")))
        return;
      if (line[0] !== "+") old.push(line.slice(1));
      if (line[0] !== "-") newCount++;
    }
    if (!old.length) return;
    const needle = "\n" + old.join("\n") + "\n";
    const match = text.indexOf(needle);
    if (match < 0 || text.indexOf(needle, match + 1) >= 0) return;
    const start = text.slice(0, match).split("\n").length;
    if (start < previousEnd) return;
    lines[header] =
        `@@ -${start},${old.length} +${start + shift - (newCount ? 0 : 1)},${newCount} @@${hunk[1]}`;
    shift += newCount - old.length;
    previousEnd = start + old.length;
  }
  return lines.join("\n");
}

// Compare two actual Git trees so renames, deletes and quoted paths receive the same scope checks.
export async function scopedDiff(
    compiler: Toolchain, parent: string, delta: string,
    allowed: (path: string, createdOrDeleted: boolean) => boolean, signal?: AbortSignal,
    functionName?: string) {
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
    try {
      await apply(delta);
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      try {
        const repaired = await repairHeaders(delta, async file => {
          if (!allowed(file, false)) return;
          const {out} = await git(["cat-file", "blob", before + ":" + file]);
          if (out.length < 2_000_000) return out;
        });
        if (!repaired || repaired === delta) throw error;
        await apply(repaired);
      } catch (repairError) {
        if (!(repairError instanceof CommandError)) throw repairError;
        throw new Error(error.message + "\nInspect the pinned source and the parent's compiler.diff. " +
            "Retry the same change with exact surrounding lines. No trial or round was consumed.");
      }
    }
    const raw = (await git(["diff", "--cached", "--raw", "--no-renames", "-z", before])).out;
    if (!raw) throw new Error("No source change");
    if (raw.length >= 1_000_000) throw new Error("Too many changed paths");
    const records = raw.split("\0");
    for (let i = 0; i < records.length - 1; i += 2) {
      const header = /^:(100644|000000) (100644|000000) [0-9a-f]+ [0-9a-f]+ ([AMD])$/.exec(records[i]);
      const path = records[i + 1];
      if (!header || !allowed(path, header[3] !== "M"))
        throw new Error("Outside selected source scope: " + path);
      if (functionName) {
        const readBlob = async (rev: string) => {
          const args = ["git", "--git-dir", dir, "cat-file", "blob", rev + ":" + path];
          const {out} = await command(args, {env, signal, captureLimit: Infinity});
          return out;
        };
        const [original, edited] = await Promise.all([readBlob(before), readBlob("")]);
        await checkFunctionEdit(original, edited, functionName);
      }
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
