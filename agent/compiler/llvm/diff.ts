import {mkdtemp, readFile, writeFile} from "node:fs/promises";
import {join, relative} from "node:path";
import type {Session} from "../../session.ts";
import {analyze} from "./diagnostics.ts";
import {invoke} from "./process.ts";

interface Comparison {
  reference: string;
  current: string;
  file: string;
  symbol?: string
}

// opt prints one definition per block. A missing definition on one side is an addition or removal.
function select(ir: string, symbol?: string) {
  if (!symbol) return ir.replace(/^; ModuleID = .*\n/, "");
  for (const match of ir.matchAll(/^define .*?@("[^"]*"|[-\w.$]+)\(/gm)) {
    const name =
        match[1]
            .replace(/^"|"$/g, "")
            .replace(/\\([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (!Buffer.from(name, "latin1").equals(Buffer.from(symbol))) continue;
    const end = ir.indexOf("\n}", match.index);
    if (end < 0) throw new Error("Incomplete IR definition for " + symbol);
    return ir.slice(match.index, end + 2) + "\n";
  }
  return "";
}

export async function irDiff(s: Session, p: Comparison, signal?: AbortSignal) {
  if (p.reference === p.current) throw new Error("Choose two distinct build IDs");
  const referenceReport = await s.analysis.projectReport(p.reference, p.file);
  const report = await s.analysis.projectReport(p.current, p.file);
  const source = s.analysis.captured(referenceReport).unit;
  if (!source.digest || source.digest !== s.analysis.captured(report).unit.digest)
    throw new Error("Expected matching source digests for " + p.file);
  async function input(id: string) {
    const detail = s.analysis.savedIR(id) ?? await analyze(s, {report: id, view: "ir"}, signal);
    const ir = await readFile(await s.evidence(detail.path), "utf8");
    return {detail, text: select(ir, p.symbol)};
  }
  const before = await input(referenceReport), after = await input(report);
  if (!before.text && !after.text) throw new Error("No IR definition for " + p.symbol);
  const root = await mkdtemp(join(s.options.work, "diff-"));
  const log = join(root, "ir.diff");
  await writeFile(join(root, "reference.ll"), before.text);
  await writeFile(join(root, "current.ll"), after.text);
  const label = (build: string) => [build, p.file, p.symbol].filter(Boolean).join("/");
  const {code, err} = await invoke(
      [
        "diff", "-u", "-L", label(p.reference), "-L", label(p.current), "reference.ll", "current.ll"
      ],
      {cwd: root, signal, log});
  if (code !== 0 && code !== 1) throw new Error("IR comparison failed: " + err);
  const path = relative(s.options.work, log);
  const detail = {
    ...p,
    report,
    referenceReport,
    view: "ir_diff",
    tool: "diff",
    path,
    origin: before.detail.origin + " -> " + after.detail.origin,
    replay: before.detail.replay || after.detail.replay,
    referenceIR: before.detail.path,
    currentIR: after.detail.path
  };
  const id = await s.analysis.registerDiagnostic(detail);
  return {
    id,
    ...detail,
    preview: code === 0 ? "No IR changes." : await s.inspect("evidence", path)
  };
}
