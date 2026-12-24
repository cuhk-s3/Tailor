import {createHash} from "node:crypto";
import {mkdtemp, readFile} from "node:fs/promises";
import {dirname, join, relative, resolve} from "node:path";
import type {Session} from "../../session.ts";
import {irStages} from "./driver.ts";
import {isolated} from "./sandbox.ts";
import {evidenceFile} from "./remarks.ts";

type View = "ir"|"inline-cost"|"instruction-cost"|"mir-after-greedy"|"assembly"|"symbols";
interface Analysis {
  report: string;
  view: View;
  costKind?: string;
  symbol?: string
}
export async function analyze(s: Session, p: Analysis, signal?: AbortSignal) {
  const {directory, unit} = s.analysis.captured(p.report);
  const root = await mkdtemp(join(s.options.work, "detail-"));
  const log = join(root, "report.txt");
  const work = dirname(directory);
  // The driver records the compiler selected for this sample. A cc1 job can name a different
  // executable when Clang runs through a launcher.
  const {clang: recorded} = JSON.parse(await readFile(await evidenceFile(work, "driver.json"), "utf8"));
  const clang = recorded === s.compiler.executable ?
      s.compiler.executable :
      await s.evidence(join(work, "llvm-build/bin/clang"));
  const captured = (name: string) => evidenceFile(directory, join(unit.id, name));
  const {job, cwd, llcOptions} = JSON.parse(await readFile(await captured("unit.json"), "utf8")) as {
    job: string[];
    cwd: string;
    llcOptions?: string[]
  };
  const raw = join(root, "ir.bc"), stages = irStages(job, raw, "");
  if (!stages) throw new Error("Expected a native object job");
  let file: string, origin: string;
  if (p.view === "assembly" || p.view === "symbols") {
    file = await captured("object.o");
    origin = "captured object";
  } else if ((unit.pipeline || llcOptions) && p.view !== "inline-cost") {
    file = await captured("optimized.bc");
    origin = "captured optimized bitcode";
  } else {
    if (p.view === "ir" && unit.digest) {
      const source = await readFile(resolve(cwd, job.at(-1)!));
      if (createHash("sha256").update(source).digest("hex") !== unit.digest)
        throw new Error("Source changed since compilation: " + unit.source);
    }
    const frontend = stages.frontend;
    frontend[0] = clang;
    for (const key
             of ["-dependency-file", "-MT", "-MQ", "-serialize-diagnostic-file", "-opt-record-file",
                 "-opt-record-format", "-opt-record-passes"])
      while (frontend.includes(key)) frontend.splice(frontend.indexOf(key), 2);
    if (p.view !== "inline-cost") frontend.splice(frontend.indexOf("-disable-llvm-passes"), 1);
    await isolated(frontend, root, cwd, join(root, "frontend.log"), signal);
    file = raw;
    origin = p.view === "inline-cost" ? "frontend IR replay" : "optimized IR replay";
  }
  const argv = analysisCommand(
      dirname(clang), file, p,
      p.view === "mir-after-greedy" && llcOptions ? llcOptions : stages.llvmOptions);
  // Keep opt warnings out of IR reused for comparisons.
  if (p.view === "ir") argv[argv.length - 1] = log;
  await isolated(argv, root, root, p.view === "ir" ? join(root, "opt.log") : log, signal);
  const path = relative(s.options.work, log);
  const detail = {
    report: p.report,
    view: p.view,
    tool: argv[0],
    origin,
    path,
    replay: file === raw || p.view === "mir-after-greedy" || p.view === "instruction-cost",
    symbol: p.view === "assembly" ? p.symbol : undefined,
    costKind: p.view === "instruction-cost" ? p.costKind ?? "throughput" : undefined
  };
  const id = await s.analysis.registerDiagnostic(detail);
  return {id, ...detail, preview: await s.inspect("evidence", path)};
}
export function analysisCommand(
    bin: string, file: string, p: Pick<Analysis, "view"|"symbol"|"costKind">,
    llvmOptions: string[] = []) {
  let argv: string[];
  switch (p.view) {
    case "assembly":
      argv = ["llvm-objdump", ...(p.symbol ? ["--disassemble-symbols=" + p.symbol] : ["-d"]), file];
      break;
    case "symbols":
      argv = ["llvm-nm", "--demangle", file];
      break;
    case "ir":
      argv = ["opt", "-S", file, "-o", "-"];
      break;
    case "inline-cost":
      argv = ["opt", ...llvmOptions, "-passes=function(print<inline-cost>)", "-disable-output", file];
      break;
    case "instruction-cost":
      argv = [
        "opt", ...llvmOptions, "-cost-kind=" + (p.costKind ?? "throughput"),
        "-passes=function(print<cost-model>)", "-disable-output", file
      ];
      break;
    case "mir-after-greedy":
      argv = [
        "llc", ...llvmOptions.filter(option => !/^--?regalloc=/.test(option)), "-regalloc=greedy",
        "-stop-after=greedy", file, "-o", "-"
      ];
      break;
  }
  argv[0] = join(bin, argv[0]);
  return argv;
}
