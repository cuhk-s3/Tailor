import {access, constants, mkdtemp, readFile, writeFile} from "node:fs/promises";
import {delimiter, dirname, join, relative, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import type {Session} from "../../session.ts";
import {invoke} from "./process.ts";
import {sandboxed} from "./sandbox.ts";

interface Definition {
  block: number;
  rhs: string
}
interface Values {
  source: string;
  target: string
}
interface Request extends Values {
  diff: string;
  inputs: Values[]
}

// Match complete instructions in opt output so unsupported semantics cannot silently disappear.
const operand = /(?:%[-\w.$]+|-?\d+|true|false)/.source;
const binary = new RegExp(
    "^(?:(?:add|sub|mul|and|or|xor|shl|lshr|ashr)(?: (?:nuw|nsw|exact|disjoint))*|icmp (?:samesign )?(?:eq|ne|[su](?:lt|le|gt|ge))) (i[1-9][0-9]?) (" +
    operand + "), (" + operand + ")$");
const cast = new RegExp(
    "^(?:sext|zext|trunc)(?: (?:nneg|nuw|nsw))* (i[1-9][0-9]?) (" + operand +
    ") to (i[1-9][0-9]?)$");

function expression(ir: string, root: string, inputs: string[], name: string) {
  if (inputs.includes(root) || new Set(inputs).size !== inputs.length)
    throw new Error("Expected distinct inputs separate from " + root);
  const definitions = new Map<string, Definition>();
  let block = 0;
  for (const line of ir.split("\n")) {
    if (/^\S/.test(line)) block++;
    const match = /^  (%[-\w.$]+) = (.+)$/.exec(line);
    if (match) definitions.set(match[1], {block, rhs: match[2]});
  }
  const entry = definitions.get(root)?.block;
  if (entry === undefined) throw new Error("Missing " + name + " definition for " + root);
  const types = new Map<string, string>(), names = new Map<string, string>();
  const body: string[] = [];
  let count = 0;
  function visit(value: string, expected?: string): string {
    const index = inputs.indexOf(value);
    if (index >= 0 && expected) {
      names.set(value, "%in" + index);
      if (!types.has(value)) types.set(value, expected);
    }
    if (!names.has(value)) {
      const def = definitions.get(value);
      if (!def || def.block !== entry)
        throw new Error("Map external value " + value + " as an input");
      if (count >= 64) throw new Error("Select at most 64 instructions per side");
      const op = binary.exec(def.rhs), conversion = cast.exec(def.rhs);
      const match = op ?? conversion;
      if (!match || Number(match[1].slice(1)) > 64 ||
          (conversion && Number(conversion[3].slice(1)) > 64))
        throw new Error(
            "Unsupported integer expression at " + value +
            ". Choose a smaller slice or map this value as an input.");
      const local = "%v" + count++;
      names.set(value, local);
      const rhs = def.rhs.replace(/%[-\w.$]+/g, v => visit(v, match[1]));
      types.set(value, conversion ? conversion[3] : def.rhs.startsWith("icmp") ? "i1" : match[1]);
      body.push("  " + local + " = " + rhs);
    }
    if (expected && expected !== types.get(value)) throw new Error("Type mismatch for " + value);
    return names.get(value)!;
  }
  const result = visit(root);
  const type = types.get(root);
  const args = inputs
                   .map((value, i) => {
                     if (!types.has(value)) throw new Error("Unused input " + value);
                     return types.get(value) + " %in" + i;
                   })
                   .join(", ");
  const signature = type + " (" + args + ")";
  const text =
      [`define ${type} @${name}(${args}) {`, ...body, `  ret ${type} ${result}`, "}"].join("\n");
  return {signature, text};
}

export function verificationPair(reference: string, current: string, p: Request) {
  const src = expression(reference, p.source, p.inputs.map(v => v.source), "src");
  const tgt = expression(current, p.target, p.inputs.map(v => v.target), "tgt");
  if (src.signature !== tgt.signature)
    throw new Error("Input and result types must match across expressions");
  return src.text + "\n\n" + tgt.text + "\n";
}

export function verdict(output: string) {
  if (/\btimeout\b|timed out/i.test(output)) return "timeout";
  if (/^(?:Reverse transformation|Transformation) doesn't verify!$/m.test(output) &&
      /^Example:$/m.test(output))
    return "counterexample";
  if (!/ERROR:|doesn't verify!/.test(output) &&
      output.trimEnd().endsWith("\nThese functions seem to be equivalent!"))
    return "verified";
  return "unknown";
}

async function aliveTV() {
  const local = fileURLToPath(new URL("../../../.deps/alive2/bin/alive-tv", import.meta.url));
  const paths = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const file of [local, ...paths.map(dir => resolve(dir, "alive-tv"))]) {
    if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
  throw new Error("Install Alive2 at .deps/alive2/bin/alive-tv or put alive-tv on PATH");
}

export async function verifyIR(s: Session, p: Request, signal?: AbortSignal) {
  const diff = s.analysis.functionDiff(p.diff);
  const read = async (file: string) =>
      readFile(await s.evidence(join(dirname(diff.path), file)), "utf8");
  const pair = verificationPair(await read("reference.ll"), await read("current.ll"), p);
  const tool = await aliveTV();
  const root = await mkdtemp(join(s.options.work, "verify-"));
  const log = join(root, "alive-tv.log");
  await writeFile(join(root, "pair.ll"), pair);
  const {argv, env} = await sandboxed(
      [tool, "--always-verify", "--bidirectional", "--smt-to=5000", "pair.ll"], root);
  let status: string;
  try {
    const {code, out, err} =
        await invoke(argv, {cwd: root, env, signal, timeout: 15000, group: true, log});
    status = code === 0 ? verdict(out + (err ? "\n" + err : "")) : "unknown";
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof Error && error.message.startsWith("Timed out:"))) throw error;
    status = "timeout";
  }
  const detail = {
    ...p,
    status,
    view: "verify_ir",
    report: diff.report,
    symbol: diff.symbol,
    origin: diff.origin,
    replay: diff.replay,
    tool,
    path: relative(s.options.work, log),
    pair: relative(s.options.work, join(root, "pair.ll")),
    scope: "Local equivalence assuming paired inputs. Excludes memory and path conditions."
  };
  const id = await s.analysis.registerDiagnostic(detail);
  return {id, ...detail, preview: await s.inspect("evidence", detail.path)};
}
