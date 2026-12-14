// Symbol weights retain their image because local names can occur in several binaries or objects.
export interface SymbolWeight {
  image: string;
  symbol: string;
  value: number
}
export interface Profile {
  metric: "cpu-samples"|"text-symbol-bytes";
  source: string[];
  build?: string;
  project?: string;
  compilerRevision?: string;
  rows: SymbolWeight[];
  issue?: string
}
export function parseProfile(text: string): Profile {
  const p = JSON.parse(text);
  if (!p || !["cpu-samples", "text-symbol-bytes"].includes(p.metric) || !Array.isArray(p.source) ||
      (p.build !== undefined && typeof p.build !== "string") ||
      (p.project !== undefined && typeof p.project !== "string") ||
      (p.compilerRevision !== undefined && typeof p.compilerRevision !== "string") ||
      !p.source.length || !p.source.every((s: unknown) => typeof s === "string") ||
      !Array.isArray(p.rows) ||
      !p.rows.every(
          (r: SymbolWeight) => r && typeof r.symbol === "string" && typeof r.image === "string" &&
              Number.isSafeInteger(r.value) && r.value > 0) ||
      (p.issue !== undefined && typeof p.issue !== "string") || (!p.rows.length && !p.issue))
    throw new Error("Expected profile metric, source and positive symbol weights or an issue");
  return {
    metric: p.metric,
    source: p.source,
    build: p.build,
    project: p.project,
    compilerRevision: p.compilerRevision,
    rows: p.rows,
    issue: p.issue
  };
}
