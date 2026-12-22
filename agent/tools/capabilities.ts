import {Type} from "typebox";
import type {Session} from "../session.ts";
import {text, tool} from "./definition.ts";

export function searchParameters(
    s: Session, query: string, limit: number, parent?: string, scope?: string, offset = 0) {
  const backend = s.backend;
  const needle = query.trim().toLowerCase();
  const domains = Object.entries(parent ? s.parameterDomains(parent) : backend.parameters);
  const matches = domains.filter(
      ([name, option]) => (!scope || scope === "all" || scope === option.scope) &&
          (name + " " + option.help).toLowerCase().includes(needle));
  // Group spellings across stages before pagination so a broad query exposes related options
  // together.
  const spelling = (name: string) => name.replace(/^[^:]+:/, "").replace(/^-+/, "").toLowerCase();
  matches.sort(([a], [b]) => {
    const left = spelling(a), right = spelling(b);
    const exact = Number(right === needle) - Number(left === needle);
    return exact || left.localeCompare(right);
  });
  return {
    backend: backend.name,
    scopes: [...new Set(domains.map(([, domain]) => domain.scope))].sort(),
    parameters: Object.fromEntries(matches.slice(offset, offset + limit)),
    total: matches.length,
    nextOffset: offset + limit < matches.length ? offset + limit : null,
  };
}

export function capabilitiesTool(s: Session) {
  const backend = s.backend;
  const scopes = new Set(Object.values(backend.parameters).map(d => d.scope));
  return tool(
      "compiler_capabilities",
      "Discover parameter domains, pass pipelines, editable heuristic files and optimization regions for this compiler. Search all available compiler stages by parameter name or help text. Use the returned keys directly in tune_parameters.",
      Type.Object({
        parent: Type.Optional(text),
        query: Type.Optional(Type.String()),
        scope: Type.Optional(
            Type.Union([Type.Literal("all"), ...Array.from(scopes, scope => Type.Literal(scope))])),
        offset: Type.Optional(Type.Integer({minimum: 0})),
        limit: Type.Optional(Type.Integer({minimum: 1, maximum: 100}))
      }),
      async ({parent, query = "", scope, offset = 0, limit = 25}) => {
        return {
          ...searchParameters(s, query, limit, parent, scope, offset),
          passes: backend.passes,
          heuristics: backend.heuristics,
          heuristicFunctions: backend.heuristicFunctions,
          regions: backend.regions
        };
      });
}
