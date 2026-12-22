import {Type, type Static} from "typebox";
import type {Session} from "../session.ts";
import {common, text, tool} from "./definition.ts";
import {declarations, policySearch, policyStrategy} from "./tuning/tools.ts";

const region = Type.Union([Type.Literal("middle-end"), Type.Literal("back-end")]);
const target = Type.Union(
    [
      Type.Object({scope: Type.Literal("project")}, {additionalProperties: false}),
      Type.Object(
          {scope: Type.Literal("file"), files: Type.Array(text, {minItems: 1, uniqueItems: true})},
          {additionalProperties: false}),
      Type.Object(
          {scope: Type.Literal("function"), file: text, symbol: text}, {additionalProperties: false})
    ],
    {
      description:
          "Project code affected by this edit. Implement file and function guards inside the source patch."
    });
async function sourceProposal<T extends {target?: Static<typeof target>}>(s: Session, p: T) {
  if (p.target?.scope === "file") await s.analysis.projectFiles(p.target.files);
  if (p.target?.scope === "function") await s.analysis.projectFiles([p.target.file]);
  return p;
}
const proposal = {
  target: Type.Optional(target),
  ...common,
  invariant: Type.String(
      {minLength: 1, description: "State the semantic or machine invariant the change must preserve."}),
  diff: Type.String({
    minLength: 1,
    maxLength: 1_000_000,
    description: "Incremental unified diff relative to the measured parent."
  })
};
export function sourceTools(s: Session) {
  return [
    tool(
        "change_policy",
        "Choose among legal actions. Use heuristic for scoring, features or ranking and decision for specific choices. Name the policy and patch the declared compiler regions, including Advisor interfaces if needed. Declare new CLI parameters with defaults. Optional search combines new and existing parameters in one trial.",
        Type.Object({
          ...proposal,
          mode: Type.Union([Type.Literal("heuristic"), Type.Literal("decision")]),
          policy: text,
          regions: Type.Array(region, {minItems: 1, uniqueItems: true}),
          parameters: Type.Optional(declarations),
          search: Type.Optional(policySearch)
        }),
        async (p, signal) => s.experiment(
            "change_policy", await sourceProposal(s, p), {
              scope: {regions: p.regions},
              diff: p.diff,
              parameters: p.parameters,
              strategy: p.search && policyStrategy(s, p.search, signal)
            },
            signal)),
    tool(
        "change_optimization",
        "Implement the full transformation or lowering hypothesis in the selected region. Cover the related patterns, legality conditions and code-generation changes together, and identify the project checks that exercise them.",
        Type.Object({...proposal, region}),
        async (p, signal) => s.experiment(
            "change_optimization", await sourceProposal(s, p),
            {scope: {regions: [p.region]}, diff: p.diff}, signal)),
  ];
}
