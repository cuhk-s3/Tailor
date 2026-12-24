import {readFileSync} from "node:fs";
import {stat} from "node:fs/promises";
import {basename, dirname, join, resolve} from "node:path";
import type {Recipe} from "../../../agent/compiler/customization.ts";
import {quote} from "../../../agent/compiler/llvm/build.ts";
import {builds, compile} from "./build.ts";

interface Suite {
  search: string[];
  heldout: string[];
  inner?: Record<string, number>
}
interface Job {
  suite: string;
  command: string;
  repeat: number
}
interface Manifest {
  version: number;
  projects: Record<string, Job>;
  suites: Record<string, Suite>
}

const manifest: Manifest =
    JSON.parse(readFileSync(join(import.meta.dirname, "workloads.json"), "utf8"));
const projects = resolve(import.meta.dirname, "../../../third_party/bench/cpp");
const data = resolve(import.meta.dirname, "../../../.deps/datasets");
const pytools = join(data, "pytools");
const python = join(pytools, "pyperformance/data-files/benchmarks");

function input(suite: string, name: string, id: string) {
  switch (suite) {
    case "silesia":
      return join(data, "files", id);
    case "json":
      return join(data, "json", id + ".json");
    case "kodak":
      return join(data, "kodak", id + (name === "libpng" ? ".png" : ".ppm"));
    case "audio":
      return join(data, "audio", id + ".wav");
    case "video":
      return join(data, "video", id + ".y4m");
    case "models":
      return join(data, "models", id + ".glb");
    case "awfy":
      return join(data, "awfy", id + ".lua");
    case "links":
      return join(data, "links", id + ".tar");
    case "pyperformance":
      return join(python, "bm_" + id, "run_benchmark.py");
  }
}

async function command(name: string, cases: string[]) {
  const {suite, command, repeat} = manifest.projects[name];
  const binary = builds[name].binary;
  if (name === "redis" || name === "postgres") {
    const clients = join(data, "clients");
    await stat(join(clients, basename(binary)));
    return [
      "python3", join(import.meta.dirname, "servers.py"), name, "{build}", clients, command,
      ...cases
    ];
  }
  const lines = ["build=$1", "cd \"$build\"", "exec > /dev/null"];
  if (name === "lua") lines.push("cd " + quote(join(data, "awfy")));
  if (name === "cpython")
    lines.push("export PYTHONHASHSEED=706 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=" + quote(pytools));
  for (const id of cases) {
    const file = input(suite, name, id);
    const info = file ? await stat(file) : undefined;
    if (info && (!info.isFile() || !info.size)) throw new Error("Invalid workload input " + file);
    const args = command.split(" ").slice(1).map(
        arg => quote(arg.replaceAll("{case}", id)
                         .replaceAll("{input}", file ?? "")
                         .replaceAll("{bytes}", String(info?.size))
                         .replaceAll("{inner}", String(manifest.suites[suite].inner?.[id]))
                         .replaceAll("{pyperformance}", python)
                         .replaceAll("{linkArgs}", "@response.txt")));
    if (name === "mold") {
      const dir = quote(id);
      lines.push(
          "cd \"$build\"",
          `if [ ! -d ${dir}/probe.elf.repro ]; then mkdir -p ${dir}; tar xf ${quote(file!)} -C ${
              dir}; fi`,
          `cd ${dir}/probe.elf.repro`);
    }
    const run = `"$build/${binary}" ${args.join(" ")}`;
    lines.push(
        repeat === 1 ? run : `i=0; while [ "$i" -lt ${repeat} ]; do ${run}; i=$((i+1)); done`);
  }
  return ["sh", "-ec", lines.join("\n"), name, "{build}"];
}

export async function fixedRecipe(project: string): Promise<Recipe|undefined> {
  if (dirname(project) !== projects) return;
  const name = basename(project);
  const entry = manifest.projects[name];
  if (!entry || !builds[name]) throw new Error("Missing native performance recipe for " + name);
  const {suite} = entry;
  const {search, heldout} = manifest.suites[suite];
  if (!search.length || !heldout.length ||
      new Set([...search, ...heldout]).size !== search.length + heldout.length)
    throw new Error("Expected distinct cases in " + suite);
  const {check, application} = builds[name];
  const benchmark = await command(name, search);
  const test = check ? ["sh", "-ec", "src=$PWD\ncd \"$1\"\n" + check, "check", "{build}"] :
                       await command(name, search.slice(0, 1));
  return {
    workload: {name, suite, version: manifest.version, search},
    build: [compile(name)],
    tests: [test],
    application,
    benchmark
  };
}

export async function heldoutRecipe(recipe: Recipe) {
  const workload = recipe.workload;
  if (!workload) return;
  const {name, suite, version, search} = workload;
  const list = manifest.suites[suite];
  if (version !== manifest.version || manifest.projects[name]?.suite !== suite ||
      JSON.stringify(search) !== JSON.stringify(list.search) ||
      JSON.stringify(recipe.benchmark) !== JSON.stringify(await command(name, list.search)))
    throw new Error("Workload differs from the delivered search recipe");
  return {cases: list.heldout, benchmark: await command(name, list.heldout)};
}
