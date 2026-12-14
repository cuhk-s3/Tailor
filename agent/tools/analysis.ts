import {analyze} from "../compiler/llvm/diagnostics.ts";
import {Type} from "typebox";
import type {Session} from "../session.ts";
import {text, tool} from "./definition.ts";

export function profileTool(s: Session) {
  return tool(
      "collect_profile",
      "Collect a fresh objective-specific profile of one retained measured build. Choose a sample or paired control build ID from analysis_context. Returns a new evidence ID and the largest symbol weights. Uses no experiment rounds.",
      Type.Object({build: text}), (p, signal) => s.collectProfile(p.build, signal));
}

export function analysisTools(s: Session) {
  return [
    tool(
        "analysis_context",
        "Query shared evidence. Overview lists builds, inputs, profiles and reports. Units lists a build's translation units. Functions ranks project linkage names by CPU samples or text bytes and returns matching files and unit IDs, followed by unweighted remark symbols. Profile returns raw symbol weights. Symbol looks up an exact linkage name across builds and inputs.",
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
              if (p.build || p.profile || p.symbol) throw new Error("Overview accepts only an offset");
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
        "Replace the agent notes in the session's shared-context.md. Keep cumulative findings, evidence IDs, blockers and next steps. The session maintains measured results separately in the same file.",
        Type.Object({notes: text}), p => s.updateContext(p.notes)),
    tool(
        "analyze_unit",
        "Aggregate optimization decisions and machine outcomes for one captured translation unit. Compare its paired control automatically. Select an exact symbol to see its remarks, costs and machine instruction mix.",
        Type.Object({
          build: text,
          unit: text,
          symbol: Type.Optional(text),
          offset: Type.Optional(Type.Integer({minimum: 0}))
        }),
        p => s.analysis.analyze(p.build, p.unit, p.symbol, p.offset)),
    tool(
        "read_analysis",
        "Read a saved report or imported optimization record by evidence ID. An exact symbol also finds matching supplied optimization records.",
        Type.Object(
            {id: text, symbol: Type.Optional(text), offset: Type.Optional(Type.Integer({minimum: 0}))}),
        p => s.analysis.view(p.id, p.symbol, p.offset)),
  ];
}

export function llvmDiagnostics(s: Session) {
  return tool(
      "analysis_detail",
      "Drill down from a collected unit report to its object disassembly, IR or diagnostic cost and allocation analyses. A symbol filter for disassembly uses object-file spelling.",
      Type.Object({
        report: text,
        view: Type.Union([
          Type.Literal("assembly"), Type.Literal("symbols"), Type.Literal("ir"),
          Type.Literal("inline-cost"), Type.Literal("instruction-cost"), Type.Literal("mir-after-greedy")
        ]),
        symbol: Type.Optional(text),
        costKind: Type.Optional(Type.Union([
          Type.Literal("throughput"), Type.Literal("latency"), Type.Literal("code-size"),
          Type.Literal("size-latency")
        ]))
      }),
      (p, signal) => analyze(s, p, signal));
}
