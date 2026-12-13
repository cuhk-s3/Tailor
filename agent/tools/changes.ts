import {Type} from "typebox";
import type {Session} from "../session.ts";
import type {CustomizationBackend} from "../compiler/customization.ts";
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
export function sourceTools(s: Session, backend: CustomizationBackend) {
  return [
    tool(
        "change_heuristic",
        "Change how the compiler ranks legal choices. Select a heuristic from compiler_capabilities. Only edits to its existing allowlisted files are accepted.",
        Type.Object({...proposal, heuristic: text}),
        (p, signal) => s.experiment(
            "change_heuristic", p,
            async (parent, sample) => {
              await sample(await backend.change(parent, {heuristic: p.heuristic}, p.diff, signal));
            },
            signal)),
    tool(
        "change_optimization",
        "Implement or revise an optimization within the selected middle-end or back-end region. Changes can affect legality, transformations or code generation.",
        Type.Object(
            {...proposal, region: Type.Union([Type.Literal("middle-end"), Type.Literal("back-end")])}),
        (p, signal) => s.experiment(
            "change_optimization", p,
            async (parent, sample) => {
              await sample(await backend.change(parent, {region: p.region}, p.diff, signal));
            },
            signal)),
  ];
}
