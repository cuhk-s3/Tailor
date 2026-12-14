import {Type} from "typebox";
import type {Session} from "../session.ts";
import {text, tool} from "./definition.ts";

export function capabilitiesTool(s: Session) {
  const backend = s.backend;
  return tool(
      "compiler_capabilities",
      "Discover parameter domains, pass pipelines, editable heuristic files and optimization regions for this compiler. Search parameters by name or help text.",
      Type.Object({
        parent: Type.Optional(text),
        query: Type.Optional(Type.String()),
        scope: Type.Optional(text),
        offset: Type.Optional(Type.Integer({minimum: 0})),
        limit: Type.Optional(Type.Integer({minimum: 1, maximum: 100}))
      }),
      async ({parent, query = "", scope, offset = 0, limit = 25}) => {
        const needle = query.toLowerCase();
        const matches = Object.entries(parent ? s.parameterDomains(parent) : backend.parameters)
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
          heuristicFunctions: backend.heuristicFunctions,
          regions: backend.regions
        };
      });
}
