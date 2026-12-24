import {verifyIR} from "../compiler/llvm/verify.ts";
import {irDiff} from "../compiler/llvm/diff.ts";
import {analyze} from "../compiler/llvm/diagnostics.ts";
import {Type} from "typebox";
import type {Session} from "../session.ts";
import {searchParameters} from "./capabilities.ts";
import {text, tool} from "./definition.ts";

export function profileTool(s: Session) {
  return tool(
      "collect_profile",
      "Collect a fresh objective-specific profile of one retained measured build. Choose a sample or paired control build ID from analysis_overview. Returns a new evidence ID and the largest symbol weights. Uses no experiment rounds.",
      Type.Object({build: text}), (p, signal) => s.collectProfile(p.build, signal));
}

const offset = Type.Optional(Type.Integer({minimum: 0}));
const exact = Type.String({
  minLength: 1,
  pattern: "[^*]",
  description: "Exact name. Omit optional filters to include all names."
});
const filters = {
  offset,
  location: Type.Optional(Type.String({
    minLength: 1,
    description: "Exact source location for joint remarks. Metrics remain function-wide."
  })),
  query: Type.Optional(Type.String({
    minLength: 1,
    description: "Find related remarks and compiler controls by free text, such as a pass name."
  }))
};

type ReportView = Awaited<ReturnType<Session["analysis"]["view"]>>;

function present(s: Session, view: ReportView, query?: string) {
  // Joint pages already contain the remarks from both stages.
  const compact = (f: ReportView["function"]) =>
      f && {symbol: f.symbol, metrics: f.metrics, opcodes: f.opcodes};
  const result = view.joint ?
      {...view, function: compact(view.function), controlFunction: compact(view.controlFunction)} :
      view;
  if (!query?.trim()) return result;
  const needle = query.toLowerCase().trim();
  const matches = (key: string) => key.toLowerCase().includes(needle);
  return {
    ...result,
    controls: {
      ...searchParameters(s, query, 10),
      passes: Object.entries(s.backend.passes)
                  .flatMap(([scope, passes]) => passes.filter(matches).map(pass => ({scope, pass})))
    }
  };
}

export function analysisTools(s: Session) {
  return [
    tool(
        "analysis_overview", "List inputs, measured builds, profiles, reports and diagnostics.",
        Type.Object({offset}), p => s.analysis.catalog(undefined, p.offset)),
    tool(
        "list_units", "List captured translation units for a measured build.",
        Type.Object({build: text, offset}), p => s.analysis.catalog(p.build, p.offset)),
    tool(
        "rank_functions",
        "Rank project functions by CPU samples or text bytes with matching files and unit IDs. Empty arguments select the baseline and its latest profile. Omit filters for all files and symbols.",
        Type.Object({
          build: Type.Optional(text),
          profile: Type.Optional(text),
          file: Type.Optional(exact),
          symbol: Type.Optional(exact),
          offset,
          limit: Type.Optional(Type.Integer({minimum: 1, maximum: 50}))
        }),
        (p, signal) => s.analysis.queryFunctions(p, signal)),
    tool(
        "read_profile", "Read raw symbol weights from one profile.",
        Type.Object({profile: text, symbol: Type.Optional(exact), offset}),
        async p => s.analysis.profileRows(p.profile, p.symbol, p.offset)),
    tool(
        "lookup_symbol", "Find an exact linkage name across builds and inputs.",
        Type.Object({symbol: exact, offset}),
        (p, signal) => s.analysis.lookup(p.symbol, p.offset, signal)),
    tool(
        "write_shared_context",
        "Write the complete shared-context.md document. Cite registered evidence with [[evidence:ID]].",
        Type.Object({notes: Type.String()}), p => s.updateContext(p.notes)),
    tool(
        "edit_shared_context",
        "Replace one unique exact passage in shared-context.md. Read it first with inspect.",
        Type.Object({before: text, after: Type.String()}), p => s.updateContext(p.after, p.before)),
    tool(
        "analyze_unit",
        "Collect a measured unit report. Optionally select an exact linkage name for a joint view with its paired control.",
        Type.Object({build: text, unit: text, symbol: Type.Optional(exact), offset}),
        async p => present(s, await s.analysis.analyze(p.build, p.unit, p.symbol, p.offset))),
    tool(
        "read_analysis",
        "Read a saved report. Select a measured symbol to filter joint remarks by location or query.",
        Type.Object({id: text, symbol: Type.Optional(exact), ...filters}),
        async p => present(s, await s.analysis.view(p.id, p.symbol, p.offset, p), p.query)),
    tool(
        "compare_analysis",
        "Compare one function across two distinct measured report IDs for the same unit. Use report IDs from analysis_overview.",
        Type.Object({current: text, reference: text, symbol: exact, ...filters}),
        async p => present(
            s,
            await s.analysis.view(
                p.current, p.symbol, p.offset,
                {compareTo: p.reference, location: p.location, query: p.query}),
            p.query)),
  ];
}

export function llvmDiagnostics(s: Session) {
  return tool(
      "analysis_detail",
      "Drill down from a collected unit report to its object disassembly, IR or diagnostic cost and allocation analyses. Returns a diagnostic evidence ID and origin. A symbol filter for disassembly uses object-file spelling.",
      Type.Object({
        report: text,
        view: Type.Union([
          Type.Literal("assembly"), Type.Literal("symbols"), Type.Literal("ir"),
          Type.Literal("inline-cost"), Type.Literal("instruction-cost"),
          Type.Literal("mir-after-greedy")
        ]),
        symbol: Type.Optional(text),
        costKind: Type.Optional(Type.Union([
          Type.Literal("throughput"), Type.Literal("latency"), Type.Literal("code-size"),
          Type.Literal("size-latency")
        ]))
      }),
      (p, signal) => analyze(s, p, signal));
}

export function irDiffTool(s: Session) {
  return tool(
      "ir_diff",
      "Compare optimized LLVM IR from two distinct measured build IDs. Select a project-relative file and optionally one exact IR function name. Returns a unified diff preview and a citable evidence ID.",
      Type.Object({reference: text, current: text, file: text, symbol: Type.Optional(exact)}),
      (p, signal) => irDiff(s, p, signal));
}

export function verifyIRTool(s: Session) {
  const value = Type.String({pattern: "^%[-.a-zA-Z0-9_$]+$"});
  return tool(
      "verify_ir",
      "Use Alive2 to check local integer expression equivalence in a function ir_diff. Give reference and current SSA roots as source and target. Explicitly pair corresponding inputs. The result assumes this mapping and excludes surrounding control flow and memory.",
      Type.Object({
        diff: text,
        source: value,
        target: value,
        inputs: Type.Array(
            Type.Object({source: value, target: value}, {additionalProperties: false}),
            {maxItems: 64})
      }),
      (p, signal) => verifyIR(s, p, signal));
}
