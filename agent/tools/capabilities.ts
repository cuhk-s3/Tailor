import {Type} from "typebox";
import type {CustomizationBackend} from "../compiler/customization.ts";
import {text, tool} from "./definition.ts";

export function capabilitiesTool(backend: CustomizationBackend) {
  return tool(
      "compiler_capabilities",
      "Search compiler parameters by name or help text. Results are paged and include the scope and original spelling. Use the returned name in tune_parameters.",
      Type.Object({
        query: Type.Optional(Type.String()),
        scope: Type.Optional(text),
        offset: Type.Optional(Type.Integer({minimum: 0})),
        limit: Type.Optional(Type.Integer({minimum: 1, maximum: 100}))
      }),
      async ({query = "", scope, offset = 0, limit = 25}) => {
        const needle = query.toLowerCase();
        const matches = Object.entries(backend.parameters)
                            .filter(
                                ([name, option]) => (!scope || scope === option.scope) &&
                                    (name + " " + option.help).toLowerCase().includes(needle));
        return {
          backend: backend.name,
          parameters: Object.fromEntries(matches.slice(offset, offset + limit)),
          total: matches.length,
          nextOffset: offset + limit < matches.length ? offset + limit : null,
          passes: backend.passes,
          heuristics: backend.heuristics,
          regions: backend.regions
        };
      });
}
