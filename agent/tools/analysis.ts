import {analyze} from "../compiler/llvm/diagnostics.ts";
import {Type} from "typebox";
import type {Session} from "../session.ts";
import {searchParameters} from "./capabilities.ts";
import {text, tool} from "./definition.ts";

export function profileTool(s: Session) {
  return tool(
      "collect_profile",
      "Collect a fresh objective-specific profile of one retained measured build. Choose a sample or paired control build ID from analysis_context. Returns a new evidence ID and the largest symbol weights. Uses no experiment rounds.",
      Type.Object({build: text}), (p, signal) => s.collectProfile(p.build, signal));
}

const selection = {
  symbol: Type.Optional(text),
  offset: Type.Optional(Type.Integer({minimum: 0})),
  compareTo: Type.Optional(Type.String({
    minLength: 1,
    description:
        "Measured reference report ID for the same unit and symbol. Defaults to the paired control."
  })),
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
      passes:
          Object.entries(s.backend.passes)
              .flatMap(([scope, passes]) => passes.filter(matches).map(pass => ({scope, pass}))),
      heuristics:
          Object.fromEntries(Object.entries(s.backend.heuristics)
                                 .filter(([name, files]) => matches(name) || files.some(matches)))
    }
  };
}

export function analysisTools(s: Session) {
  return [
    tool(
        "analysis_context",
        "Query shared evidence. Overview lists builds, inputs, profiles, reports and diagnostics. Units lists a build's translation units. Functions ranks project linkage names by CPU samples or text bytes and returns matching files and unit IDs, followed by unweighted remark symbols. Profile returns raw symbol weights. Symbol looks up an exact linkage name across builds and inputs.",
        Type.Object({
          query: Type.Optional(Type.Union([
            Type.Literal("overview"), Type.Literal("units"), Type.Literal("functions"),
            Type.Literal("profile"), Type.Literal("symbol")
          ])),
          build: Type.Optional(text),
          profile: Type.Optional(text),
          file: Type.Optional(text),
          symbol: Type.Optional(text),
          offset: Type.Optional(Type.Integer({minimum: 0})),
          limit: Type.Optional(Type.Integer({minimum: 1, maximum: 50}))
        }),
        async (p, signal) => {
          const query = p.query ??
              (p.profile    ? "profile" :
                   p.build  ? "units" :
                   p.symbol ? "symbol" :
                              "overview");
          if (query === "functions") return s.analysis.queryFunctions(p, signal);
          if (p.file || p.limit !== undefined)
            throw new Error("File and limit require the functions query");
          switch (query) {
            case "overview":
              if (p.build || p.profile || p.symbol)
                throw new Error("Overview accepts only an offset");
              return s.analysis.catalog(undefined, p.offset);
            case "units":
              if (!p.build || p.profile || p.symbol)
                throw new Error("Units requires a build ID and accepts only an offset filter");
              return s.analysis.catalog(p.build, p.offset);
            case "profile":
              if (!p.profile || p.build)
                throw new Error("Profile requires a profile ID and accepts symbol and offset filters");
              return s.analysis.profileRows(p.profile, p.symbol, p.offset);
            case "symbol":
              if (!p.symbol || p.build || p.profile)
                throw new Error(
                    "Symbol requires an exact linkage name and accepts only an offset filter");
              return s.analysis.lookup(p.symbol, p.offset, signal);
          }
        }),
    tool(
        "update_shared_context",
        "Write free-form Markdown about program semantics and cross-stage findings. Use [[evidence:ID]] for checked citations. Supply replace to edit one exact passage, otherwise notes replaces the document.",
        Type.Object({notes: Type.String(), replace: Type.Optional(text)}),
        p => s.updateContext(p.notes, p.replace)),
    tool(
        "analyze_unit",
        "Collect a unit report. Select an exact symbol to relate middle-end and machine remarks, function metrics, diagnostics and profile evidence. compareTo, location and query require a symbol.",
        Type.Object({build: text, unit: text, ...selection}),
        async p =>
            present(s, await s.analysis.analyze(p.build, p.unit, p.symbol, p.offset, p), p.query)),
    tool(
        "read_analysis",
        "Read saved evidence. A measured report and symbol support the same joint analysis as analyze_unit. Use compareTo for a different measured reference and query to search both stages and available controls.",
        Type.Object({id: text, ...selection}),
        async p => present(s, await s.analysis.view(p.id, p.symbol, p.offset, p), p.query)),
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
