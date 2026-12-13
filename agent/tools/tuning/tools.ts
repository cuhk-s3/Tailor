import {Type, type Static} from "typebox";
import {type CustomizationBackend, IncompatibleParameters, validateValue, type ParameterValue, type Plan, type Stage} from "../../compiler/customization.ts";
import type {Session} from "../../session.ts";
import {common, text, tool} from "../definition.ts";
import {gridPoints, minimumSearch, searchSize, tune, type Axis} from "./tuners.ts";

const closed = {
  additionalProperties: false
};
const scalar = Type.Union([Type.Number(), Type.Boolean(), Type.String(), Type.Array(Type.String())]);
const automatic = {
  mode: Type.Literal("automatic"),
  tuner: Type.Union([Type.Literal("grid"), Type.Literal("optuna")]),
  budget: Type.Integer({minimum: minimumSearch, maximum: 64})
};
const entry = Type.Object({name: text, value: scalar}, closed);
const many = {
  minItems: 1,
  maxItems: 64
};
const dimension = Type.Union([
  Type.Object({name: text, values: Type.Array(scalar, {minItems: 1, uniqueItems: true})}, closed),
  Type.Object(
      {name: text, min: Type.Integer(), max: Type.Integer(), step: Type.Integer({minimum: 1})}, closed),
]);
const pipelineTarget = Type.Optional(Type.Union([
  Type.Object({scope: Type.Literal("project")}, closed),
  Type.Object(
      {scope: Type.Literal("file"), files: Type.Array(text, {minItems: 1, uniqueItems: true})}, closed)
]));
const stage = {
  scope: text,
  passes: Type.Array(text, many)
};
const passOrderRequest = Type.Union([
  Type.Object(
      {
        mode: Type.Literal("manual"),
        target: pipelineTarget,
        order: Type.Array(Type.Object(stage, closed), many)
      },
      closed),
  Type.Object(
      {
        ...automatic,
        target: pipelineTarget,
        stages: Type.Array(Type.Object({...stage, reorder: Type.Boolean()}, closed), many),
        reorderStages: Type.Boolean()
      },
      closed),
  Type.Object(
      {
        mode: Type.Literal("patch"),
        target: Type.Object({scope: Type.Literal("function"), file: text, symbol: text}, closed),
        diff: text
      },
      closed)
]);
function distinct(names: string[]) {
  if (new Set(names).size !== names.length) throw new Error("Repeated tuning parameter");
}
function parameterAxis(backend: CustomizationBackend, d: Static<typeof dimension>) {
  const check = (value: ParameterValue) => validateValue(backend.parameters, d.name, value);
  if ("values" in d) {
    d.values.forEach(check);
    return {name: d.name, size: d.values.length, value: (i: number) => d.values[i]};
  }
  check(d.min);
  check(d.max);
  if (d.min > d.max || backend.parameters[d.name].kind !== "value")
    throw new Error("Expected an integer parameter range");
  return {
    name: d.name,
    size: Math.floor((d.max - d.min) / d.step) + 1,
    value: (i: number) => d.min + i * d.step
  };
}

// Mixed-radix digits select a remaining element at each position, covering every permutation once.
export function orderSpace(stages: (Stage&{reorder: boolean})[], reorderStages: boolean) {
  const axes: Axis[] = [];
  function permutation(length: number, label: string, enabled: boolean) {
    const start = axes.length;
    if (enabled)
      for (let i = 0; i < length - 1; i++) axes.push({name: label + "-" + i, size: length - i});
    return (point: number[]) => {
      const remaining = Array.from({length}, (_, i) => i), order: number[] = [];
      while (remaining.length > 1) {
        const index = enabled ? point[start + order.length] : 0;
        order.push(remaining.splice(index, 1)[0]);
      }
      order.push(...remaining);
      return order;
    };
  }
  const blocks = permutation(stages.length, "stage", reorderStages);
  const passes = stages.map((s, i) => permutation(s.passes.length, "pass-" + i, s.reorder));
  return {
    axes,
    order: (point: number[]) => blocks(point).map(
        i => ({scope: stages[i].scope, passes: passes[i](point).map(j => stages[i].passes[j])}))
  };
}

// Emit one mixed-radix point per multiset permutation. Equal remaining items are interchangeable.
function*
    permutationPoints(items: string[], enabled: boolean, blocks = false, previous = ""):
        Generator<number[]> {
  if (!enabled || items.length < 2) {
    yield [];
    return;
  }
  // Adjacent module fragments that commute have a single rendered order. Skip equivalent
  // suffixes and keep a canonical order inside each contiguous run of such fragments.
  const commutes = (a: string, b: string) => a + "," + b === b + "," + a;
  if (blocks && items.every(item => commutes(item, items[0]))) {
    yield Array<number>(items.length - 1).fill(0);
    return;
  }
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (seen.has(item) || (blocks && item < previous && commutes(previous, item))) continue;
    seen.add(item);
    const rest = items.slice();
    rest.splice(index, 1);
    for (const suffix of permutationPoints(rest, true, blocks, item)) yield [index, ...suffix];
  }
}

function pipelineSearch(
    backend: CustomizationBackend, stages: (Stage&{reorder: boolean})[], reorderStages: boolean,
    budget: number) {
  const space = orderSpace(stages, reorderStages);
  const key = (point: number[]) => backend.pipeline(space.order(point));
  const reserve = new Map<string, number[]>();
  // Keep at most one budget's worth of distinct fallbacks. Optuna can still propose any point
  // in the full space, including orders far beyond this prefix.
  const blockDigits = reorderStages ? stages.length - 1 : 0;
  function collect(index: number, digits: number[]) {
    if (index < stages.length) {
      for (const permutation of permutationPoints(stages[index].passes, stages[index].reorder)) {
        collect(index + 1, [...digits, ...permutation]);
        if (reserve.size === budget) break;
      }
      return;
    }
    const initial = Array<number>(blockDigits).fill(0);
    const blocks = space.order([...initial, ...digits]).map(stage => backend.pipeline([stage]));
    for (const prefix of permutationPoints(blocks, reorderStages, true)) {
      const point = [...prefix, ...digits];
      reserve.set(key(point), point);
      if (reserve.size === budget) break;
    }
  }
  const positions = space.axes.reduce((n, axis) => Math.min(budget, n * axis.size), 1);
  for (const point of gridPoints(space.axes, positions)) reserve.set(key(point), point);
  if (reserve.size < positions) collect(0, []);
  if (reserve.size < minimumSearch)
    throw new Error(
        `Search space has ${reserve.size} distinct pipelines; at least ${minimumSearch} required`);
  return {axes: space.axes, key, reserve};
}

export function tuningTools(s: Session, backend: CustomizationBackend) {
  return [
    tool(
        "tune_parameters",
        "Default to automatic tuning. Combine as many relevant interacting parameters, flags and values as the hypothesis supports. Search broad ranges together in at least 15 configurations. Reserve manual mode for an exact assignment strongly supported by evidence.",
        Type.Object({
          ...common,
          files: Type.Optional(Type.Array(text, {
            minItems: 1,
            uniqueItems: true,
            description:
                "Project-relative sources from analysis_context for the baseline. Omit for build-wide tuning."
          })),
          request: Type.Union([
            Type.Object(
                {mode: Type.Literal("manual"), settings: Type.Array(entry, {minItems: 1})}, closed),
            Type.Object({...automatic, space: Type.Array(dimension, {minItems: 1})}, closed)
          ])
        }),
        async (p, signal) => {
          const files = p.files && await s.analysis.projectFiles(p.files);
          const req = p.request;
          if (req.mode === "manual") {
            distinct(req.settings.map(e => e.name));
            const values = Object.fromEntries(req.settings.map(e => [e.name, e.value]));
            return s.experiment("tune_parameters", p, async (parent, sample) => {
              await sample(backend.configure(parent, values, files));
            }, signal);
          }
          distinct(req.space.map(e => e.name));
          const axes = req.space.map(d => parameterAxis(backend, d));
          searchSize(axes, req.budget);
          return s.experiment(
              "tune_parameters", p,
              (parent, sample, dir) => tune(req.tuner, axes, req.budget, dir, async indices => {
                const values = Object.fromEntries(axes.map((a, i) => [a.name, a.value(indices[i])]));
                let plan;
                try {
                  plan = backend.configure(parent, values, files);
                } catch (e) {
                  if (e instanceof IncompatibleParameters) return undefined;
                  throw e;
                }
                return sample(plan);
              }, signal), signal);
        }),
    tool(
        "tune_pass_order",
        "Choose the target independently of the pass-manager stage scope. Use automatic tuning for project or file targets. For a named IR function use patch mode and edit only llvm/lib/Passes/PassBuilderPipelines.cpp to select the file and linkage name. Include all relevant passes and stages for the hypothesis. Explore the widest dependency-compatible set of orders across and within stages, with at least 15 configurations. For bounded InstCombine runs use instcombine<no-verify-fixpoint> when available. Reserve manual mode for an exact sequence strongly supported by evidence.",
        Type.Object({...common, request: passOrderRequest}),
        async (p, signal) => {
          const req = p.request;
          if (req.mode === "patch") {
            const [file] = await s.analysis.projectFiles([req.target.file]);
            return s.experiment(
                "tune_pass_order", p,
                {scope: {functionTarget: {file, symbol: req.target.symbol}}, diff: req.diff}, signal);
          }
          const files = req.target?.scope === "file" && await s.analysis.projectFiles(req.target.files);
          function assign(parent: Plan, pipeline: string): Plan {
            if (!files) return {...parent, pipeline};
            const overrides = Object.fromEntries(files.map(file => [file, pipeline]));
            return {...parent, filePipelines: {...parent.filePipelines, ...overrides}};
          }
          if (req.mode === "manual") {
            const pipeline = backend.pipeline(req.order);
            return s.experiment("tune_pass_order", p, async (parent, sample) => {
              await sample(assign(parent, pipeline));
            }, signal);
          }
          backend.pipeline(req.stages);
          const space = pipelineSearch(backend, req.stages, req.reorderStages, req.budget);
          return s.experiment(
              "tune_pass_order", p,
              (parent, sample, dir) => tune(
                  req.tuner, space.axes, req.budget, dir,
                  point => sample(assign(parent, space.key(point))), signal, space),
              signal);
        }),
  ];
}
