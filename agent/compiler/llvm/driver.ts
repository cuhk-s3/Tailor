// Clang remains responsible for option parsing, target selection and linking.
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {appendFileSync, closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {pathToFileURL} from "node:url";

export interface Driver {
  clang: string;
  opt: string;
  trace: string;
  defaults?: string[];
  flags: string[];
  llcFlags?: string[];
  fileLlcFlags?: Record<string, string[]>;
  fileFlags?: Record<string, string[]>;
  filePipelines?: Record<string, string|null>;
  traceFiles?: string[];
  analysis?: string;
  pipeline?: string
}
export function jobs(plan: string): string[][] {
  return plan.split("\n").filter(line => /^\s+"/.test(line)).map(line => {
    const words: string[] = [];
    let rest = line.trim();
    while (rest) {
      const match = /^"((?:[^"\\]|\\.)*)"(?:\s+|$)/.exec(rest);
      if (!match) throw new Error("Unsupported clang -### job: " + rest);
      words.push(match[1].replace(/\\(["\\])/g, "$1"));
      rest = rest.slice(match[0].length);
    }
    return words;
  });
}
export function irStages(job: string[], raw: string, optimized: string) {
  const lang = job.lastIndexOf("-x"), output = job.indexOf("-o"), action = job.indexOf("-emit-obj");
  if (!job.includes("-cc1") || action < 0 || output < 0 || lang < 0 ||
      !["c", "c++", "cpp-output", "c++-cpp-output", "objective-c", "objective-c++", "ir"].includes(
          job[lang + 1]))
    return;
  if (lang + 3 !== job.length) throw new Error("Unrecognized cc1 input layout");
  const frontend = [...job], backend = [...job];
  frontend[action] = "-emit-llvm-bc";
  frontend[output + 1] = raw;
  backend[lang + 1] = "ir";
  backend[lang + 2] = optimized;
  for (const key of ["-dependency-file", "-MT", "-MQ"]) {
    while (backend.includes(key)) backend.splice(backend.indexOf(key), 2);
  }
  frontend.splice(2, 0, "-disable-llvm-passes");
  backend.splice(2, 0, "-disable-llvm-passes");
  return {frontend, backend, llvmOptions: job.flatMap((arg, i) => arg === "-mllvm" ? [job[i + 1]] : [])};
}
function codegenOptions(job: string[]) {
  const optimization = job.find(arg => /^-O[0-3szg]$/.test(arg)) ?? "-O0";
  const options = [/^-O[sz]$/.test(optimization) ? "-O2" : optimization === "-Og" ? "-O1" : optimization];
  for (const [key, flag] of [
           ["-triple", "-mtriple"], ["-mrelocation-model", "-relocation-model"], ["-target-cpu", "-mcpu"],
           ["-target-abi", "-target-abi"], ["-mfloat-abi", "-float-abi"]]) {
    const i = job.indexOf(key);
    if (i >= 0) options.push(flag + "=" + job[i + 1]);
  }
  const model = job.find(arg => arg.startsWith("-mcmodel="));
  if (model) options.push(model.replace("-mcmodel=", "-code-model="));
  const features = job.flatMap((arg, i) => arg === "-target-feature" ? [job[i + 1]] : []);
  if (features.length) options.push("-mattr=" + features.join(","));
  return options;
}
function execute(argv: string[], trace?: string) {
  const stderr = trace ? openSync(trace, "w") : undefined;
  try {
    const child =
        spawnSync(argv[0], argv.slice(1), {stdio: ["inherit", "inherit", stderr ?? "inherit"]});
    if (child.error) throw child.error;
    if (child.status !== 0)
      throw new Error(
          `${argv[0]} failed (${child.signal ?? child.status})` +
          (trace ? ". Diagnostics: " + trace : ""));
  } finally {
    if (stderr !== undefined) closeSync(stderr);
  }
}
// Preserve a recipe's own remark destination. The analysis copy belongs to this native object job.
function record(job: string[], dest: string, trace?: string) {
  if (trace) job = [...job.slice(0, 2), "-fdebug-pass-manager", ...job.slice(2)];
  const existing = job.indexOf("-opt-record-file");
  if (existing < 0) {
    execute([...job.slice(0, 2), "-opt-record-file", dest, ...job.slice(2)], trace);
    return;
  }
  execute(job, trace);
  const fmt = job.indexOf("-opt-record-format");
  if ((fmt < 0 || job[fmt + 1] === "yaml") && existsSync(job[existing + 1]))
    copyFileSync(job[existing + 1], dest);
}
function clangJobs(argv: string[], tmp: string) {
  const plan = spawnSync(
      argv[0], ["-###", ...argv.slice(1)],
      {env: {...process.env, TMPDIR: tmp}, encoding: "utf8", maxBuffer: 16 << 20});
  if (plan.error) throw plan.error;
  if (plan.status !== 0 || /^clang[^:]*: error:/m.test(plan.stderr)) throw new Error(plan.stderr);
  return jobs(plan.stderr);
}
function drive() {
  const [file, language, ...args] = process.argv.slice(2);
  const config: Driver = JSON.parse(readFileSync(file, "utf8"));
  const end = args.indexOf("--");
  function invocation(flags: string[]) {
    const guarded = (options: string[]) =>
        options.length ? ["--start-no-unused-arguments", ...options, "--end-no-unused-arguments"] : [];
    const pos = end < 0 ? args.length : end;
    return [
      config.clang, ...(language === "c++" ? ["--driver-mode=g++"] : []),
      ...guarded(config.defaults ?? []), ...args.slice(0, pos), ...guarded(flags), ...args.slice(pos)
    ];
  }
  const argv = invocation(config.flags);
  appendFileSync(config.trace, JSON.stringify({cwd: process.cwd(), argv}) + "\n");
  if (args.some(a => ["-E", "-M", "-MM", "--version", "-###", "--help"].includes(a)))
    return execute(argv);
  const tmp = mkdtempSync(join(tmpdir(), "clang-"));
  try {
    const commands = clangJobs(argv, tmp);
    const device = commands.some(
        job => job.some(
            a => a.startsWith("-flto") || a.includes("fopenmp-is-target-device") ||
                a === "-fcuda-is-device"));
    const tunedFiles = commands.map(job => {
      if (!job.includes("-cc1") || !job.includes("-emit-obj")) return;
      const source = resolve(job.at(-1)!);
      if (Object.hasOwn(config.fileFlags ?? {}, source) ||
          Object.hasOwn(config.filePipelines ?? {}, source) ||
          Object.hasOwn(config.fileLlcFlags ?? {}, source))
        return source;
    });
    const scoped = tunedFiles.some(Boolean);
    if (!scoped && !config.pipeline && !config.llcFlags?.length &&
        (!config.analysis || device ||
         !commands.some(job => job.includes("-emit-obj") && job.includes("-cc1")))) {
      execute(argv);
      for (const job of commands) {
        if (job.includes("-cc1") && (job.includes("-emit-obj") || job.includes("-emit-llvm-bc")))
          appendFileSync(config.trace, JSON.stringify({input: job.at(-1)}) + "\n");
      }
      return;
    }
    if (!commands.length) return execute(argv);
    if (device) throw new Error("Custom pipelines and file settings require native translation units");
    const scopedPlans = new Map<string, string[][]>();
    for (const [index, original] of commands.entries()) {
      let job = original;
      const tunedFile = tunedFiles[index];
      if (tunedFile && config.fileFlags && Object.hasOwn(config.fileFlags, tunedFile)) {
        // Reuse Clang's option lowering for this unit, keeping the original linker's object path.
        const flags = config.fileFlags[tunedFile], key = JSON.stringify(flags);
        let scopedJobs = scopedPlans.get(key);
        if (!scopedJobs) {
          scopedJobs = clangJobs(invocation(flags), tmp);
          scopedPlans.set(key, scopedJobs);
        }
        job = scopedJobs[index];
        if (scopedJobs.length !== commands.length || !job?.includes("-cc1") ||
            !job.includes("-emit-obj") || job.at(-1) !== original.at(-1) || !job.includes("-o"))
          throw new Error("File settings must preserve the native object job for " + tunedFile);
        job[job.indexOf("-o") + 1] = original[original.indexOf("-o") + 1];
      }
      const raw = join(tmp, "frontend.bc"), optimized = join(tmp, "optimized.bc");
      const stages = irStages(job, raw, optimized);
      if (!stages) {
        execute(job);
        continue;
      }
      const dir = config.analysis && mkdtempSync(join(config.analysis, "unit-"));
      const source = resolve(job.at(-1)!);
      const pipeline = config.filePipelines && Object.hasOwn(config.filePipelines, source) ?
          config.filePipelines[source] ?? undefined :
          config.pipeline;
      const passTrace = dir && config.traceFiles?.includes(source) ? join(dir, "passes.log") : undefined;
      const llcFlags = config.fileLlcFlags?.[source] ?? config.llcFlags ?? [];
      const llcOptions =
          llcFlags.length ? [...codegenOptions(job), ...stages.llvmOptions, ...llcFlags] : undefined;
      if (pipeline) {
        execute(stages.frontend);
        execute(
            [
              config.opt, ...stages.llvmOptions, "-verify-each", "-passes=" + pipeline,
              ...(passTrace ? ["-debug-pass-manager"] : []),
              ...(dir ? ["-pass-remarks-output=" + join(dir, "middle.yaml")] : []), raw, "-o", optimized
            ],
            passTrace);
      } else if (llcOptions) {
        // Clang emits its normally optimized module when no explicit opt pipeline was selected.
        const frontend = [...stages.frontend];
        frontend.splice(2, 1);
        frontend[frontend.indexOf("-o") + 1] = optimized;
        if (dir)
          record(frontend, join(dir, "middle.yaml"), passTrace);
        else
          execute(frontend);
      }
      if (dir && (pipeline || llcOptions)) copyFileSync(optimized, join(dir, "optimized.bc"));
      if (llcOptions) {
        execute([
          join(dirname(config.opt), "llc"), "-filetype=obj", ...llcOptions,
          ...(dir ? ["-pass-remarks-output=" + join(dir, "codegen.yaml")] : []), optimized, "-o",
          job[job.indexOf("-o") + 1]
        ]);
      } else if (pipeline && dir)
        record(stages.backend, join(dir, "codegen.yaml"));
      else if (pipeline)
        execute(stages.backend);
      else if (dir)
        record(job, join(dir, "compile.yaml"), passTrace);
      else
        execute(job);
      if (dir) {
        const output = job[job.indexOf("-o") + 1];
        if (output !== "-" && existsSync(output)) copyFileSync(output, join(dir, "object.o"));
        const info = statSync(source, {throwIfNoEntry: false});
        const digest = info?.isFile() && info.size <= 64 * 1024 * 1024 ?
            createHash("sha256").update(readFileSync(source)).digest("hex") :
            undefined;
        writeFileSync(join(dir, "unit.json"), JSON.stringify({
          source,
          digest,
          cwd: process.cwd(),
          job,
          target: job[job.indexOf("-triple") + 1],
          cpu: job.includes("-target-cpu") ? job[job.indexOf("-target-cpu") + 1] : "",
          features: job.flatMap((a, i) => a === "-target-feature" ? [job[i + 1]] : []),
          llcOptions,
          pipeline
        }));
      }
      appendFileSync(
          config.trace, JSON.stringify({input: job.at(-1), pipeline, llcOptions, tunedFile}) + "\n");
    }
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    drive();
  } catch (error) {
    console.error(String(error));
    process.exitCode = 1;
  }
}
