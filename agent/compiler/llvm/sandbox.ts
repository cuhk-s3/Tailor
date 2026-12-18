import {mkdir} from "node:fs/promises";
import {homedir} from "node:os";
import {join} from "node:path";

import {command} from "./process.ts";

export async function isolated(
    argv: string[], root: string, cwd: string, log: string, signal?: AbortSignal, timeout = 300_000,
    mounts: string[] = []) {
  const sandbox = await sandboxed(argv, root, mounts);
  return command(sandbox.argv, {cwd, env: sandbox.env, log, signal, timeout, group: true});
}

export async function sandboxed(argv: string[], root: string, mounts: string[] = []) {
  const tmp = join(root, ".tmp");
  await mkdir(tmp, {recursive: true});
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: tmp,
    PYTHONUSERBASE: process.env.PYTHONUSERBASE ?? join(homedir(), ".local"),
    TMPDIR: tmp,
    TMP: tmp,
    LANG: "C",
    LC_ALL: "C",
    CLANG_MODULE_CACHE_PATH: join(tmp, "modules"),
    xcrun_nocache: "1"
  };
  if (process.env.CMAKE_BUILD_PARALLEL_LEVEL)
    env.CMAKE_BUILD_PARALLEL_LEVEL = process.env.CMAKE_BUILD_PARALLEL_LEVEL;
  if (process.env.DEVELOPER_DIR) env.DEVELOPER_DIR = process.env.DEVELOPER_DIR;
  if (process.platform === "darwin") {
    const profile =
        "(version 1)(allow default)(deny network*)(deny file-write*)(deny signal)(allow signal (target children))(allow signal (target self))(allow file-write* (subpath " +
        JSON.stringify(root) + ") (literal \"/dev/null\") (literal \"/dev/zero\"))";
    argv = ["/usr/bin/sandbox-exec", "-p", profile, ...argv];
  } else if (process.platform === "linux") {
    argv = [
      "bwrap", "--die-with-parent", "--unshare-all", "--ro-bind", "/", "/", "--dev", "/dev",
      "--proc", "/proc", "--bind", root, root, ...mounts, "--", ...argv
    ];
  } else
    throw new Error("Build isolation requires macOS or Linux with bubblewrap");
  return {argv, env};
}
