import {Type, type Static} from "typebox";
import {type CustomizationBackend, IncompatibleParameters, validateValue, type ParameterValue, type Stage} from "../../compiler/customization.ts";
import type {Session} from "../../session.ts";
import {common, text, tool} from "../definition.ts";
import {tune, type Axis} from "./tuners.ts";

const closed = {
  additionalProperties: false
};
const scalar = Type.Union([Type.Number(), Type.Boolean(), Type.String(), Type.Array(Type.String())]);
const automatic = {
  mode: Type.Literal("automatic"),
  tuner: Type.Union([Type.Literal("grid"), Type.Literal("optuna")]),
  budget: Type.Integer({minimum: 1, maximum: 64})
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
const stage = {
  scope: text,
  passes: Type.Array(text, many)
};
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

export function tuningTools(s: Session, backend: CustomizationBackend) {
  return [
    tool(
        "tune_parameters",
        "Measure one explicit compiler configuration, or delegate a bounded parameter space to a tuner. Use compiler_capabilities for names and domains.",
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
        "Measure one explicit pipeline, or let a tuner permute the declared stages and pass lists. Fixed stages keep their relative pass order. Use compiler_capabilities for available scopes and passes.",
        Type.Object(
            {
              ...common,
              request: Type.Union([
                Type.Object(
                    {mode: Type.Literal("manual"), order: Type.Array(Type.Object(stage, closed), many)},
                    closed),
                Type.Object(
                    {
                      ...automatic,
                      stages: Type.Array(Type.Object({...stage, reorder: Type.Boolean()}, closed), many),
                      reorderStages: Type.Boolean()
                    },
                    closed),
              ])
            }),
        async (p, signal) => {
          const req = p.request;
          if (req.mode === "manual") {
            const pipeline = backend.pipeline(req.order);
            return s.experiment("tune_pass_order", p, async (parent, sample) => {
              await sample({...parent, pipeline});
            }, signal);
          }
          backend.pipeline(req.stages);
          const space = orderSpace(req.stages, req.reorderStages);
          return s.experiment("tune_pass_order", p, (parent, sample, dir) => {
            const seen = new Map<string, number|undefined>();
            return tune(req.tuner, space.axes, req.budget, dir, async point => {
              const pipeline = backend.pipeline(space.order(point));
              if (!seen.has(pipeline)) seen.set(pipeline, await sample({...parent, pipeline}));
              return seen.get(pipeline);
            }, signal);
          }, signal);
        }),
  ];
}
