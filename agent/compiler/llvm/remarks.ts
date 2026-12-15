import {createReadStream} from "node:fs";
import {readFile, readdir, realpath, stat} from "node:fs/promises";
import {basename, dirname, join, relative} from "node:path";
import {createInterface} from "node:readline";
import {parseDocument} from "yaml";
import {contained} from "../../paths.ts";
import type {Decision, FunctionEvidence, Report, Unit, AnalysisProvider} from "../../analysis.ts";

export async function evidenceFile(root: string, path: string) {
  const file = await realpath(join(root, path));
  if (!contained(root, file) || !(await stat(file)).isFile())
    throw new Error("Expected a regular evidence file inside its build");
  return file;
}
async function units(directory: string, project: string): Promise<Unit[]> {
  const result: Unit[] = [];
  for (const item of await readdir(directory, {withFileTypes: true})) {
    if (!item.isDirectory() || !/^unit-[\w-]+$/.test(item.name)) continue;
    let file;
    try {
      file = await evidenceFile(directory, join(item.name, "unit.json"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    const {source, target, cpu, features, pipeline, digest} = JSON.parse(await readFile(file, "utf8"));
    const build = join(dirname(directory), "build");
    const name = contained(build, source) ? "{build}/" + relative(build, source) :
        contained(project, source)        ? "{project}/" + relative(project, source) :
                                            source;
    result.push({id: item.name, source: name, digest, target, cpu, features, pipeline});
  }
  return result.sort((a, b) => a.source.localeCompare(b.source) || a.id.localeCompare(b.id));
}
interface Remark {
  Pass?: string;
  Name?: string;
  Function?: string;
  DebugLoc?: {File?: string; Line?: number; Column?: number};
  Args?: Record<string, unknown>[]
}
function add(rows: Map<string, FunctionEvidence>, r: Remark, kind: string, backend: boolean) {
  if (typeof r.Function !== "string" || typeof r.Pass !== "string" || typeof r.Name !== "string")
    return false;
  let row = rows.get(r.Function);
  if (!row) {
    row = {symbol: r.Function, decisions: [], machine: [], metrics: {}, opcodes: Object.create(null)};
    rows.set(r.Function, row);
  }
  const args = (Array.isArray(r.Args) ? r.Args : [])
                   .map(
                       a => Object.fromEntries(
                           Object.entries(a)
                               .filter(([, v]) => typeof v === "string" || typeof v === "number")
                               .map(([k, v]) => [k, String(v)])));
  if (r.Pass === "asm-printer" && r.Name === "InstructionMix") {
    for (const a of args)
      for (const [key, v] of Object.entries(a))
        if (key.startsWith("INST_") && /^\d+$/.test(v)) {
          const op = key.slice(5);
          row.opcodes[op] = (row.opcodes[op] ?? 0) + Number(v);
        }
    return true;
  }
  const loc = r.DebugLoc;
  const decision: Decision = {
    pass: r.Pass,
    name: r.Name,
    kind,
    location: loc?.File && [loc.File, loc.Line, loc.Column].join(":"),
    args
  };
  const machine = backend || /^(asm-printer|regalloc|prologepilog|gisel-.*|machine-.*)$/.test(r.Pass);
  (machine ? row.machine : row.decisions).push(decision);
  const fields: Record < string,
      string >= r.Pass === "asm-printer" && r.Name === "InstructionCount" ?
      {NumInstructions: "instructions"} :
      r.Pass === "prologepilog" && r.Name === "StackSize"     ? {NumStackBytes: "stackBytes"} :
      r.Pass === "regalloc" && r.Name === "SpillReloadCopies" ? {
        NumSpills: "spills",
        NumReloads: "reloads",
        TotalSpillsCost: "spillCost",
        TotalReloadsCost: "reloadCost"
      } :
                                                                {};
  for (const a of args)
    for (const [key, metric] of Object.entries(fields))
      if (a[key] !== undefined && Number.isFinite(Number(a[key]))) row.metrics[metric] = Number(a[key]);
  return true;
}
export async function readRemarks(files: {path: string; backend?: boolean}[]): Promise<Report> {
  const rows = new Map<string, FunctionEvidence>(), issues: string[] = [];
  for (const file of files) {
    const reader = createReadStream(file.path),
          lines = createInterface({input: reader, crlfDelay: Infinity});
    let kind = "", body = "", errors = 0, oversized = false;
    const finish = () => {
      if (!kind) return;
      try {
        if (oversized) throw new Error();
        const doc = parseDocument(body, {schema: "core", uniqueKeys: true});
        if (doc.errors.length || !add(rows, doc.toJS({maxAliasCount: 0}), kind, !!file.backend))
          errors++;
      } catch {
        errors++;
      }
      kind = "";
      body = "";
      oversized = false;
    };
    try {
      for await (const line of lines) {
        if (line.startsWith("---")) {
          finish();
          kind = /^---\s+!(\w+)/.exec(line)?.[1] ?? "";
        } else if (line === "...")
          finish();
        else if (kind && !oversized) {
          body += line + "\n";
          oversized = body.length > 1_000_000;
        }
      }
      finish();
    } finally {
      reader.destroy();
      lines.close();
    }
    if (errors) issues.push(basename(file.path) + ": " + errors + " unreadable records");
  }
  if (!rows.size) issues.push("No function-level optimization records available");
  return {
    functions: [...rows.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)),
    artifacts: files.map(f => f.path),
    issues
  };
}
// Clang's function boundary comments carry the IR linkage name even when the object ABI adds a prefix.
async function readAssembly(path: string): Promise<Report> {
  const reader = createReadStream(path), lines = createInterface({input: reader, crlfDelay: Infinity});
  const functions: FunctionEvidence[] = [];
  let current: FunctionEvidence|undefined;
  try {
    for await (const line of lines) {
      const start = /\s(?:[#;@]|\/\/)\s*-- Begin function ([^\s]+)\s*$/.exec(line);
      if (start) {
        current = {
          symbol: start[1],
          metrics: {assemblyInstructionLines: 0},
          opcodes: Object.create(null),
          decisions: [],
          machine: []
        };
        functions.push(current);
        continue;
      }
      if (/-- End function\s*$/.test(line)) {
        current = undefined;
        continue;
      }
      const op = /^\s+([a-zA-Z][\w.]*)\b(?!:)/.exec(line);
      if (current && op) {
        current.metrics.assemblyInstructionLines++;
        current.opcodes[op[1]] = (current.opcodes[op[1]] ?? 0) + 1;
      }
    }
  } finally {
    reader.destroy();
    lines.close();
  }
  return {
    functions,
    artifacts: ["inputs/" + basename(path)],
    issues: functions.length ? [] : ["No Clang function boundaries found"]
  };
}
async function remarkFiles(directory: string, id: string, paths: string[]) {
  const files = [];
  const native = ["compile.yaml", "middle.yaml", "codegen.yaml"].filter(name => paths.includes(name));
  const rust = paths.filter(name => /\.(opt|lto|codegen)\.opt\.yaml$/.test(name)).sort();
  for (const name of [...native, ...rust]) {
    files.push({
      path: await evidenceFile(directory, join(id, name)),
      backend: name === "codegen.yaml" || name.endsWith(".codegen.opt.yaml")
    });
  }
  return files;
}

export const llvmAnalysis: AnalysisProvider = {
  units,
  async symbols(directory, unit, signal) {
    const names = new Set<string>();
    const paths = await readdir(join(directory, unit.id));
    for (const {path} of await remarkFiles(directory, unit.id, paths)) {
      const reader = createReadStream(path, {signal}),
            lines = createInterface({input: reader, crlfDelay: Infinity});
      try {
        for await (const line of lines)
          if (line.startsWith("Function:")) {
            const value = line.slice(9).trim();
            if (value.startsWith("'") || value.startsWith("\"")) {
              const parsed = parseDocument(value).toJS();
              if (typeof parsed === "string") names.add(parsed);
            } else
              names.add(value);
          }
      } finally {
        reader.destroy();
        lines.close();
      }
    }
    return names;
  },
  async collect(directory, unit) {
    const paths = await readdir(join(directory, unit.id));
    const files = await remarkFiles(directory, unit.id, paths);
    const report = await readRemarks(files);
    report.artifacts = [
      ...files.map(f => relative(directory, f.path)),
      ...["object.o", "unit.json", "optimized.bc"]
          .filter(p => paths.includes(p))
          .map(p => join(unit.id, p))
    ];
    return report;
  },
  async importFile(file) {
    if (/\.s$/i.test(file)) return readAssembly(file);
    if (!/\.opt\.ya?ml$/i.test(file)) return;
    const report = await readRemarks([{path: file, backend: file.endsWith(".codegen.opt.yaml")}]);
    report.artifacts = ["inputs/" + basename(file)];
    return report;
  },
};
