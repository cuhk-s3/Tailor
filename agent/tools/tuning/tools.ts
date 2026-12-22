import {Type, type Static, type TProperties} from "typebox";
import {type CustomizationBackend, IncompatibleParameters, validateValue, type Domain, type ParameterValue, type Plan, type Stage} from "../../compiler/customization.ts";
import type {Strategy, Session} from "../../session.ts";
import {common, text, tool} from "../definition.ts";
import {tune, type Axis, type Pipelines, type Tuner} from "./tuners.ts";

const closed = {
  additionalProperties: false
};
const scalar = Type.Union([Type.Number(), Type.Boolean(), Type.String(), Type.Array(Type.String())]);
function automatic<T extends TProperties>(fields: T) {
  return [
    Type.Object(
        {
          tuner: Type.Literal("grid"),
          ...fields,
          budget: Type.Optional(
              Type.Integer({description: "Legacy field. Grid always explores the full space."}))
        },
        closed),
    Type.Object(
        {
          tuner: Type.Literal("optuna"),
          ...fields,
          budget: Type.Integer({
            minimum: 1,
            description: "Choose the trial count. TPE uses the first 10 trials for startup sampling."
          })
        },
        closed)
  ] as const;
}
const entry = Type.Object({name: text, value: scalar}, closed);
const many = {
  minItems: 1,
  maxItems: 64
};
const filesOption = Type.Optional(Type.Array(text, {
  minItems: 1,
  uniqueItems: true,
  description:
      "Baseline project sources sharing this assignment. A dimension overrides the top-level files default."
}));
const dimension = Type.Union([
  Type.Object(
      {name: text, files: filesOption, values: Type.Array(scalar, {minItems: 1, uniqueItems: true})},
      closed),
  Type.Object(
      {
        name: text,
        files: filesOption,
        min: Type.Integer(),
        max: Type.Integer(),
        step: Type.Integer({minimum: 1})
      },
      closed),
]);
const space = Type.Array(dimension, {minItems: 1});
export const policySearch = Type.Union([...automatic({space})]);
export const declarations = Type.Array(
    Type.Object({name: text, defaultValue: Type.Union([Type.Number(), Type.Boolean()])}, closed),
    {minItems: 1});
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
  ...automatic({
    mode: Type.Literal("automatic"),
    target: pipelineTarget,
    stages: Type.Array(Type.Object({...stage, reorder: Type.Boolean()}, closed), many),
    reorderStages: Type.Boolean()
  }),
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
function parameterAxis(domains: Record<string, Domain>, d: Static<typeof dimension>) {
  const check = (value: ParameterValue) => validateValue(domains, d.name, value);
  if ("values" in d) {
    d.values.forEach(check);
    return {name: d.name, size: d.values.length, value: (i: number) => d.values[i]};
  }
  check(d.min);
  check(d.max);
  if (d.min > d.max || domains[d.name].kind !== "value")
    throw new Error("Expected an integer parameter range");
  return {
    name: d.name,
    size: Math.floor((d.max - d.min) / d.step) + 1,
    value: (i: number) => d.min + i * d.step
  };
}

async function parameterSearch(
    s: Session, domains: Record<string, Domain>, space: Static<typeof dimension>[],
    defaults?: string[]) {
  const axes = space.map(d => parameterAxis(domains, d));
  const scoped = space.some(d => d.files);
  const tunerAxes: Axis[] = [];
  // Configure interacting settings together for each file, after applying the build-wide settings.
  const bindings = new Map<string|undefined, number[]>([[undefined, []]]);
  for (const [i, d] of space.entries()) {
    const files = d.files ? await s.analysis.projectFiles(d.files) : defaults;
    tunerAxes.push({
      name: scoped ? JSON.stringify([d.name, ...(files ?? []).toSorted()]) : d.name,
      size: axes[i].size
    });
    for (const file of files ?? [undefined]) {
      const indices = bindings.get(file) ?? [];
      if (indices.some(j => space[j].name === d.name))
        throw new Error(`Repeated tuning parameter ${d.name} for ${file ?? "the build"}`);
      indices.push(i);
      bindings.set(file, indices);
    }
  }
  function configure(parent: Plan, point: number[]) {
    let plan = parent;
    for (const [file, indices] of bindings) {
      if (!indices.length) continue;
      const settings = Object.fromEntries(indices.map(i => [space[i].name, axes[i].value(point[i])]));
      plan = s.backend.configure(plan, settings, file === undefined ? undefined : [file]);
    }
    return plan;
  }
  return {axes: tunerAxes, configure};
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
    backend: CustomizationBackend, stages: (Stage&{reorder: boolean})[], reorderStages: boolean) {
  const space = orderSpace(stages, reorderStages);
  const key = (point: number[]) => backend.pipeline(space.order(point));
  const blockDigits = reorderStages ? stages.length - 1 : 0;
  function* points(index = 0, digits: number[] = []): Generator<number[]> {
    if (index < stages.length) {
      for (const permutation of permutationPoints(stages[index].passes, stages[index].reorder))
        yield* points(index + 1, [...digits, ...permutation]);
      return;
    }
    const initial = Array<number>(blockDigits).fill(0);
    const blocks = space.order([...initial, ...digits]).map(stage => backend.pipeline([stage]));
    for (const prefix of permutationPoints(blocks, reorderStages, true)) yield [...prefix, ...digits];
  }
  return {axes: space.axes, key, points};
}

function searchStrategy(
    request: {tuner: Tuner; budget?: number}, axes: Axis[],
    configure: (parent: Plan, point: number[]) => Plan, signal?: AbortSignal,
    pipelines?: Pipelines): Strategy {
  return (parent, sample, dir) => {
    return tune(request.tuner, axes, request.budget, dir, async point => {
      let plan;
      try {
        plan = configure(parent, point);
      } catch (e) {
        if (e instanceof IncompatibleParameters) return undefined;
        throw e;
      }
      return sample(plan);
    }, signal, pipelines);
  };
}

export function policyStrategy(
    s: Session, search: Static<typeof policySearch>, signal?: AbortSignal): Strategy {
  return async (plan, sample, dir) => {
    const domains = {...s.backend.parameters, ...plan.exposedParameters};
    const {axes, configure} = await parameterSearch(s, domains, search.space);
    return searchStrategy(search, axes, configure, signal)(plan, sample, dir);
  };
}

export function exposureTool(s: Session) {
  return tool(
      "expose_parameters",
      "Optionally expose hardcoded policy constants as named LLVM CLI options before tuning. Preserve the original defaults, decision rule and legality checks. Supply an incremental diff and the LLVM source files it edits. Use the returned parent with tune_parameters.",
      Type.Object({
        parent: Type.Optional(text),
        rationale: text,
        files: Type.Array(text, {minItems: 1, uniqueItems: true}),
        options: declarations,
        diff: Type.String({minLength: 1, maxLength: 1_000_000})
      }),
      (p, signal) => s.exposeParameters(p, signal));
}

export function tuningTools(s: Session, backend: CustomizationBackend) {
  return [
    tool(
        "tune_parameters",
        "Default to automatic tuning. Use parameter keys from compiler_capabilities. Combine as many relevant interacting settings as the hypothesis supports, including settings from different compilation stages. Choose the values and ranges. Grid exhausts the space. Optuna samples up to your budget, with 10 startup trials before adaptive sampling. Reserve manual mode for an exact assignment strongly supported by evidence.",
        Type.Object({
          ...common,
          files: filesOption,
          request: Type.Union([
            Type.Object(
                {mode: Type.Literal("manual"), settings: Type.Array(entry, {minItems: 1})}, closed),
            ...automatic({mode: Type.Literal("automatic"), space})
          ])
        }),
        async (p, signal) => {
          const files = p.files && await s.analysis.projectFiles(p.files);
          const req = p.request;
          if (req.mode === "manual") {
            distinct(req.settings.map(e => e.name));
            const values = Object.fromEntries(req.settings.map(e => [e.name, e.value]));
            return s.experiment(
                "tune_parameters",
                {...p, target: files ? {scope: "file", files} : undefined}, async (parent, sample) => {
                  await sample(backend.configure(parent, values, files));
                }, signal);
          }
          const {axes, configure} = await parameterSearch(
              s, p.parent ? s.parameterDomains(p.parent) : backend.parameters, req.space, files);
          const groups = req.space.map(d => d.files ?? files);
          const target = groups.every(group => group !== undefined) ?
              {scope: "file" as const, files: [...new Set(groups.flat())]} :
              undefined;
          return s.experiment(
              "tune_parameters", {...p, target}, searchStrategy(req, axes, configure, signal),
              signal);
        }),
    tool(
        "tune_pass_order",
        "For project or file targets, default to automatic search over the widest dependency-compatible orders across and within stages. Grid exhausts the distinct pipelines. Optuna samples up to your budget, with 10 startup trials before adaptive sampling. Use manual mode for an exact sequence supported by evidence. For one named function, use patch mode to measure one tuning candidate. Supply an incremental unified diff in request.diff editing only llvm/lib/Passes/PassBuilderPipelines.cpp. Guard the pass sequence by target file and IR linkage name. Select pass spellings supported by the measured compiler using compiler_capabilities.",
        Type.Object({...common, request: passOrderRequest}),
        async (p, signal) => {
          const req = p.request;
          if (req.mode === "patch") {
            const [file] = await s.analysis.projectFiles([req.target.file]);
            return s.experiment(
                "tune_pass_order", {...p, target: {...req.target, file}},
                {scope: {functionTarget: {file, symbol: req.target.symbol}}, diff: req.diff}, signal);
          }
          const files = req.target?.scope === "file" && await s.analysis.projectFiles(req.target.files);
          const proposal = {...p, target: req.target};
          function assign(parent: Plan, pipeline: string): Plan {
            if (!files) return {...parent, pipeline};
            const overrides = Object.fromEntries(files.map(file => [file, pipeline]));
            return {...parent, filePipelines: {...parent.filePipelines, ...overrides}};
          }
          if (req.mode === "manual") {
            const pipeline = backend.pipeline(req.order);
            return s.experiment("tune_pass_order", proposal, async (parent, sample) => {
              await sample(assign(parent, pipeline));
            }, signal);
          }
          backend.pipeline(req.stages);
          const space = pipelineSearch(backend, req.stages, req.reorderStages);
          const strategy = searchStrategy(
              req, space.axes, (parent, point) => assign(parent, space.key(point)), signal, space);
          return s.experiment("tune_pass_order", proposal, strategy, signal);
        }),
  ];
}
