import {Type} from "typebox";
import type {Session} from "../session.ts";
import {common, text, tool} from "./definition.ts";

const proposal = {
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
        "change_heuristic",
        "Implement a full decision rule for the observed opportunity. Combine the relevant decision features, profitability terms and affected cases within the selected heuristic scope. Check compiler_capabilities for file and function-body limits. A hardcoded decision may motivate a new feature, formula or branch. Use expose_parameters and tune_parameters when only its constant value should vary. State the invariant and expected effect.",
        Type.Object({...proposal, heuristic: text}),
        (p, signal) => s.experiment(
            "change_heuristic", p, {scope: {heuristic: p.heuristic}, diff: p.diff}, signal)),
    tool(
        "change_optimization",
        "Implement the full transformation or lowering hypothesis in the selected region. Cover the related patterns, legality conditions and code-generation changes together, and identify the project checks that exercise them.",
        Type.Object(
            {...proposal, region: Type.Union([Type.Literal("middle-end"), Type.Literal("back-end")])}),
        (p, signal) =>
            s.experiment("change_optimization", p, {scope: {region: p.region}, diff: p.diff}, signal)),
  ];
}
