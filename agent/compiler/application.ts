import {access, constants, realpath, stat} from "node:fs/promises";
import {isAbsolute, resolve} from "node:path";

import {contained} from "../paths.ts";

// The same relative command must select a local executable in both final builds.
export async function applicationPath(build: string, command: string[]) {
  if (!Array.isArray(command) || !command.every(arg => typeof arg === "string") || !command[0] ||
      isAbsolute(command[0]) || command[0].split("/").includes(".."))
    throw new Error("Expected a build-relative application executable and fixed arguments");
  const path = resolve(build, command[0]);
  if (!contained(build, await realpath(path)) || !(await stat(path)).isFile())
    throw new Error("Application must be a file inside its build directory");
  await access(path, constants.X_OK);
  return path;
}
