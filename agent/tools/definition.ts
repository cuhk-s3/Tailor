import {defineTool} from "@earendil-works/pi-coding-agent";
import {Type, type Static, type TSchema} from "typebox";

export const text = Type.String({minLength: 1});
export const argv = Type.Array(text, {minItems: 1});
export const commands = Type.Array(argv, {minItems: 1});
const parent = Type.Optional(text);
export const common = {
  parent,
  feedback: Type.Optional(Type.Object(
      {
        report: text,
        symbol: text,
        feature: Type.String(
            {minLength: 1, description: "Feature available when the proposed compiler decision runs."}),
        prediction: Type.String({
          minLength: 1,
          description: "Expected change in a later compilation or workload measurement."
        })
      },
      {
        additionalProperties: false,
        description: "Use when a later-stage observation motivates this experiment."
      })),
  evidence: Type.Optional(Type.Array(text, {
    uniqueItems: true,
    maxItems: 32,
    description: "Registered report or input IDs supporting this hypothesis."
  })),
  rationale: text
};

export function tool<S extends TSchema>(
    name: string, description: string, parameters: S,
    call: (p: Static<S>, signal?: AbortSignal) => Promise<unknown>, terminal = false) {
  return defineTool({
    name,
    label: name,
    description,
    parameters: {...parameters, additionalProperties: false},
    async execute(_id, p, signal) {
      const details = await call(p, signal);
      return {content: [{type: "text", text: JSON.stringify(details)}], details, terminate: terminal};
    },
  });
}
