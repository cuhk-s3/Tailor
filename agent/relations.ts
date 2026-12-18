import type {Decision, FunctionEvidence} from "./analysis.ts";

export interface Selection {
  compareTo?: string;
  location?: string;
  query?: string
}

interface Observation {
  stage: "middleEnd"|"backEnd";
  remark: Decision;
  current: number;
  reference: number
}

export function metricDelta(current?: FunctionEvidence, reference?: FunctionEvidence) {
  const delta: Record<string, number> = {};
  if (current && reference)
    for (const [key, value] of Object.entries(current.metrics))
      if (Object.hasOwn(reference.metrics, key)) delta[key] = value - reference.metrics[key];
  return delta;
}

// A location can cover several operations or inlined copies. Preserve the
// original arguments and multiplicity of each remark on each side.
function observations(current?: FunctionEvidence, reference?: FunctionEvidence) {
  const items = new Map<string, Observation>();
  function add(stage: Observation["stage"], remarks: Decision[], side: "current"|"reference") {
    for (const remark of remarks) {
      const key = JSON.stringify([stage, remark]);
      const item = items.get(key) ?? {stage, remark, current: 0, reference: 0};
      item[side]++;
      items.set(key, item);
    }
  }
  if (current) {
    add("middleEnd", current.decisions, "current");
    add("backEnd", current.machine, "current");
  }
  if (reference) {
    add("middleEnd", reference.decisions, "reference");
    add("backEnd", reference.machine, "reference");
  }
  return items.values();
}

export function relateFunctions(
    current: FunctionEvidence|undefined, reference: FunctionEvidence|undefined,
    options: Selection = {}, offset = 0) {
  const needle = options.query?.trim().toLowerCase();
  const sites = new Map<string|undefined, Observation[]>();
  const hits = new Set<Observation>();
  for (const item of observations(current, reference)) {
    const {location} = item.remark;
    if (options.location && location !== options.location) continue;
    if (!needle || JSON.stringify(item.remark).toLowerCase().includes(needle)) hits.add(item);
    // Missing debug information does not establish a common source site.
    if (!location && !hits.has(item)) continue;
    const site = sites.get(location);
    if (site)
      site.push(item);
    else
      sites.set(location, [item]);
  }

  const changed = (o: Observation) => !!current && !!reference && o.current !== o.reference;
  const relevant = [...sites.values()].filter(site => site.some(item => hits.has(item)));
  relevant.sort((a, b) => Number(b.some(changed)) - Number(a.some(changed)));
  const priority = (item: Observation) => 2 * Number(hits.has(item)) + Number(changed(item));
  const rows = relevant.flatMap(site => site.sort((a, b) => priority(b) - priority(a)));
  return {
    functionMetrics: {
      current: current?.metrics,
      reference: reference?.metrics,
      delta: metricDelta(current, reference)
    },
    remarks: {
      total: rows.length,
      items: rows.slice(offset, offset + 25).map(o => ({
                                                   stage: o.stage,
                                                   ...o.remark,
                                                   current: current ? o.current : undefined,
                                                   reference: reference ? o.reference : undefined
                                                 }))
    }
  };
}
