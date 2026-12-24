import type {Profile} from "../profile.ts";
import type {AnalysisProvider} from "../analysis.ts";
export type Frontend = {
  kind: "rustc"; rustc: string; cargo: string; library: string; suffix: string
}|{
  kind: "triton";
  python: string;
  version: string
};
export interface Toolchain {
  frontend?: Frontend;
  executable: string;
  version: string;
  revision?: string;
  source?: string;
  snapshot?: string;
  environment?: Record<string, string>;
  sysroot?: string
}
export type ParameterSettings = Record<string, string|string[]>;
export interface Plan {
  flags: string[];
  parameters: ParameterSettings;
  fileParameters?: Record<string, ParameterSettings>;
  level: Level;
  pipeline?: string;
  filePipelines?: Record<string, string|null>;
  exposedParameters?: Record<string, Domain>;
  functionTargets?: Record<string, string[]>;
  patch: string
}
export interface Recipe {
  workload?: {name: string; suite: string; version: number; search: string[]};
  build: string[][];
  tests: string[][];
  artifact?: string;
  benchmark?: string[];
  application?: string[]
}
export type Objective = "code-size"|"performance";
export interface Setup {
  sessionWork?: string;
  benchmarkCpu?: number;
  project: string;
  compiler: Toolchain;
  objective: Objective;
  recipe: Recipe
}
export interface Measurement {
  baseline: number;
  candidate: number;
  ratio: number;
  analysis?: {control: string; candidate?: string};
  bundle: string
}

export class Rejected extends Error {}
export type Method = "tune_parameters"|"tune_pass_order"|"change_policy"|"change_optimization";
export type Level = "baseline"|"tuning"|"policy"|"optimization";
const levels: Level[] = ["baseline", "tuning", "policy", "optimization"];
export function effectiveLevel(
    parent: Level|"heuristic", method: Method|"change_heuristic"): Level {
  // Legacy experiment records use "heuristic" for this level.
  if (parent === "heuristic") parent = "policy";
  if (method === "change_heuristic") method = "change_policy";
  const change = method === "change_optimization" ? "optimization" :
      method === "change_policy"                  ? "policy" :
                                                    "tuning";
  return levels[Math.max(levels.indexOf(parent), levels.indexOf(change))];
}
export type Scalar = string|boolean|number;
export type ParameterValue = Scalar|string[];
export interface Stage {
  scope: string;
  passes: string[]
}
export type Region = "middle-end"|"back-end";
export type Scope = {
  regions: Region[]
}|{functionTarget: {file: string; symbol: string}};
export interface Domain {
  scope: string;
  syntax: string;
  help: string;
  kind: "value"|"switch"|"argv";
  choices?: string[];
}
export interface ParameterExposure {
  files: string[];
  options: {name: string; defaultValue: number | boolean}[];
  diff: string;
}
export interface CustomizationBackend {
  exposeParameters?
      (setup: Setup, parent: Plan, exposure: ParameterExposure, directory: string, control: string,
       signal?: AbortSignal): Promise<{plan: Plan; result: Measurement}>;
  name: string;
  compiler: Toolchain;
  analysis?: AnalysisProvider;
  collectProfile?(setup: Setup, analysisDirectory: string, signal?: AbortSignal): Promise<Profile>;
  baseline(objective: Objective): Plan;
  measure(setup: Setup, plan: Plan, directory: string, control?: string, signal?: AbortSignal):
      Promise<Measurement>;
  parameters: Record<string, Domain>;
  passes: Record<string, string[]>;
  preparePolicy(
      setup: Setup, plan: Plan, options: ParameterExposure["options"], directory: string,
      signal?: AbortSignal): Promise<Plan>;
  regions: Record<Region, string[]>;
  configure(parent: Plan, values: Record<string, ParameterValue>, files?: string[]): Plan;
  pipeline(stages: Stage[]): string;
  change(parent: Plan, scope: Scope, diff: string, signal?: AbortSignal): Promise<Plan>;
}
export class IncompatibleParameters extends Error {}
export function validateValue(domains: Record<string, Domain>, name: string, value: ParameterValue) {
  if (!Object.hasOwn(domains, name)) throw new Error("Unknown tuning parameter: " + name);
  const domain = domains[name];
  const valid = domain.kind === "argv" ? Array.isArray(value) :
      domain.kind === "switch"         ? typeof value === "boolean" :
      domain.choices ? domain.choices.includes(String(value)) :
                       !Array.isArray(value) || (domain.scope !== "llvm" && domain.scope !== "llc");
  if (!valid) throw new Error("Value outside the domain of " + name);
}
