import {ModelBudget} from "./budget.ts";
import {SharedAnalysis, type Feedback, type Followup} from "./analysis.ts";
import {copyFile, cp, mkdir, mkdtemp, open, readdir, realpath, rename, rm, stat, writeFile} from "node:fs/promises";
import {basename, dirname, join, resolve} from "node:path";
import {contained, canonical} from "./paths.ts";
import {effectiveLevel, Rejected, type ParameterExposure, type Level, type Method, type Scope, type CustomizationBackend, type Recipe, type Plan, type Toolchain, type Measurement, type Setup, type Objective} from "./compiler/customization.ts";
export type {Recipe, Plan};
const correctnessSeconds = 600;
export interface Options {
  project: string;
  work: string;
  output: string;
  objective: Objective;
  limit?: number;
  maxUsd?: number;
  context: string[];
}
export interface Experiment {
  target?: {scope: "project"}|{
    scope: "file";
    files: string[]
  }
  |{
    scope: "function";
    file: string;
    symbol: string
  };
  parent?: string;
  evidence?: string[];
  feedback?: Feedback;
  rationale: string
}
export type Sample = (plan: Plan) => Promise<number|undefined>;
export type Strategy = (parent: Plan, sample: Sample, directory: string) => Promise<void>;
interface Candidate {
  plan: Plan;
  result: Measurement
}
interface Trial {
  id: string;
  method: Method;
  level: Level;
  proposal: Experiment;
  counted: boolean;
  status: string;
  samples: number;
  best?: Measurement;
  feedbackResults?: Followup[];
  error?: string
}
async function save(path: string, value: unknown) {
  await writeFile(path + ".tmp", JSON.stringify(value, null, 2) + "\n");
  await rename(path + ".tmp", path);
}
export class Session {
  readonly options: Options;
  readonly budget?: ModelBudget;
  readonly analysis: SharedAnalysis;
  readonly backend: CustomizationBackend;
  get compiler(): Toolchain {
    return this.backend.compiler;
  }
  private readonly startedAt: number;
  private setup?: Setup;
  private control?: Candidate;
  private best?: string;
  private readonly candidates = new Map<string, Candidate>();
  private readonly history: Trial[] = [];
  private readonly exposures: {id: string; parent?: string; options: ParameterExposure["options"]}[] =
      [];
  private contextNotes = "";
  private busy = false;
  finished = false;
  private constructor(options: Options, backend: CustomizationBackend, startedAt: number) {
    this.startedAt = startedAt;
    this.options = options;
    if (options.maxUsd !== undefined) this.budget = new ModelBudget(options.maxUsd);
    this.backend = backend;
    this.analysis = new SharedAnalysis(options.work, options.project, backend.analysis, {
      backend: backend.name,
      compilerVersion: backend.compiler.version,
      objective: options.objective
    });
  }
  static async create(input: Options, backend: CustomizationBackend, startedAt = performance.now()) {
    const project = await realpath(input.project), work = await canonical(resolve(input.work)),
          output = await canonical(resolve(input.output));
    if (!(await stat(project)).isDirectory() || contained(work, output) || contained(output, work))
      throw new Error("Invalid project or overlapping session paths");
    if (input.limit === undefined ? input.maxUsd === undefined :
                                    !Number.isSafeInteger(input.limit) || input.limit < 1)
      throw new Error("Expected a positive experiment limit");
    if (await stat(output).then(() => true, e => e.code === "ENOENT" ? false : Promise.reject(e)))
      throw new Error("Output already exists");
    await mkdir(dirname(work), {recursive: true});
    await mkdir(work);
    await mkdir(join(work, "inputs"));
    await mkdir(join(work, "trials"));
    for (const [i, path] of input.context.entries())
      await copyFile(path, join(work, "inputs", i + "-" + basename(path)));
    await save(join(work, "candidates.json"), []);
    const session = new Session({...input, project, work, output}, backend, startedAt);
    await session.analysis.initialize(input.context);
    await session.writeContext();
    return session;
  }
  private async writeContext(validation?: {candidate: string|null; ratio: number}) {
    const lines = [
      "# Shared experiment context", "", `- Project: ${this.options.project}`,
      `- Objective: ${this.options.objective}`,
      `- Compiler: ${this.compiler.revision ?? this.compiler.version}`,
      `- Baseline: ${this.control?.result.baseline ?? "pending"}`,
      `- Best measured trial: ${this.best ?? "baseline"}`,
      `- Remaining rounds: ${this.remaining ?? "unlimited"}`
    ];
    for (const profile of this.analysis.profileInfo()) {
      lines.push(
          "", `## Profile ${profile.id} (${profile.metric})`, "",
          `Source: ${JSON.stringify(profile.source)}`);
      if (profile.samples !== undefined) lines.push(`Total CPU samples: ${profile.samples}`);
      if (profile.issue) lines.push(`Collection issue: ${profile.issue}`);
      if (profile.symbols) lines.push("");
      for (const row of this.analysis.profileRows(profile.id).items.slice(0, 10)) {
        const weight = profile.samples ?
            `${row.value} samples (${(100 * row.value / profile.samples).toFixed(1)}%)` :
            `${row.value} bytes`;
        lines.push(`- ${weight}  ${row.image}  ${row.symbol}`);
      }
    }
    lines.push("", "## Experiments", "");
    for (const e of this.exposures)
      lines.push(`- ${e.id} exposed ${e.options.map(o => o.name).join(", ")} (parent ${
          e.parent ?? "baseline"}).`);
    for (const t of this.history) {
      const result = t.best ? `, best candidate/control ratio ${t.best.ratio}` : "";
      const parent = t.proposal.parent ?? "baseline";
      const target = t.proposal.target;
      const scope = target?.scope === "function" ? `function ${target.file} / ${target.symbol}` :
          target?.scope === "file" ? `files ${target.files.join(", ")}` :
                                     "project";
      lines.push(`- ${t.id} ${t.method} (${scope}, parent ${parent}), ${t.status}, ${
          t.samples} samples${result}. ${t.proposal.rationale}`);
    }
    if (validation)
      lines.push(
          "", `Validated selection: ${validation.candidate ?? "baseline"} (ratio ${validation.ratio}).`);
    if (this.contextNotes) lines.push("", "## Agent notes", "", this.contextNotes);
    const file = join(this.options.work, "shared-context.md");
    await writeFile(file + ".tmp", lines.join("\n") + "\n");
    await rename(file + ".tmp", file);
  }
  async updateContext(notes: string) {
    return this.exclusive(async () => {
      if (!notes.trim()) throw new Error("Supply a shared context summary");
      this.contextNotes = notes.trim();
      await this.writeContext();
      return {path: "shared-context.md"};
    });
  }
  parameterDomains(parent?: string) {
    if (!parent) return this.backend.parameters;
    const candidate = this.candidates.get(parent);
    if (!candidate) throw new Error("Unknown measured parent");
    return {...this.backend.parameters, ...candidate.plan.exposedParameters};
  }
  async exposeParameters(p: ParameterExposure&{
    parent?: string;
    rationale: string
  }, signal?: AbortSignal) {
    return this.exclusive(async () => {
      if (!this.control || !this.setup || this.explorationComplete)
        throw new Error("Measured baseline and available budget required");
      const parent = p.parent ? this.candidates.get(p.parent) : this.control;
      if (!parent) throw new Error("Unknown measured parent");
      if (!this.backend.exposeParameters) throw new Error("Backend cannot expose source parameters");
      const directory = await mkdtemp(join(this.options.work, "exposure-"));
      const id = basename(directory);
      await save(join(directory, "proposal.json"), p);
      const candidate = await this.backend.exposeParameters(
          this.setup, parent.plan, p, directory, this.control.result.bundle, signal);
      if (this.setup.objective === "code-size" && candidate.result.candidate !== parent.result.candidate)
        throw new Error(`Exposed defaults changed parent text size from ${parent.result.candidate} to ${
            candidate.result.candidate}. Inspect ${id} and repair the patch.`);
      candidate.plan.level = effectiveLevel(parent.plan.level, "tune_parameters");
      await this.analysis.register(id, candidate.result);
      this.exposures.push({id, parent: p.parent, options: p.options});
      this.candidates.set(id, candidate);
      await this.writeContext();
      return {parent: id, options: p.options, measurement: candidate.result};
    });
  }
  get remaining() {
    return this.options.limit === undefined ?
        null :
        this.options.limit - this.history.filter(t => t.counted).length;
  }
  get explorationComplete() {
    return this.remaining === 0 || !!this.budget?.stopReason;
  }
  status() {
    return {
      objective: this.options.objective,
      backend: this.backend.name,
      compiler: this.compiler,
      baseline: this.control?.result,
      best: this.best,
      remaining: this.remaining,
      budget: this.budget?.status(),
      finished: this.finished,
      exposures: this.exposures,
      trials: this.history
    };
  }
  private async exclusive<T>(fn: () => Promise<T>) {
    if (this.busy || this.finished) throw new Error("Session is busy or finished");
    this.busy = true;
    try {
      return await fn();
    } finally {
      this.busy = false;
    }
  }
  async establish(recipe: Recipe, signal?: AbortSignal) {
    return this.exclusive(async () => {
      if (this.control) throw new Error("Baseline already established");
      const args = recipe.build.flat();
      if (!args.some(a => a.includes("{compiler}") || a.includes("{cxx}")) || !recipe.tests.length ||
          recipe.tests.some(t => !t.length) || recipe.build.some(b => !b.length))
        throw new Error("Supply a compiler, build commands and correctness checks");
      if (this.options.objective === "performance" ? !recipe.benchmark?.length :
                                                     !recipe.artifact?.startsWith("{build}/"))
        throw new Error("Objective requires a benchmark command or a built artifact");
      if (recipe.stdin && !recipe.stdin[0]?.startsWith("{build}/"))
        throw new Error("The stdin command must start with an executable under {build}/");
      const setup = {
        sessionWork: this.options.work,
        project: this.options.project,
        objective: this.options.objective,
        compiler: this.compiler,
        recipe: structuredClone(recipe)
      };
      const plan = this.backend.baseline(this.options.objective);
      const dir = await mkdtemp(join(this.options.work, "baseline-"));
      const result = await this.backend.measure(setup, plan, dir, undefined, signal);
      await save(join(this.options.work, "baseline.json"), {...setup, result});
      await this.analysis.register("baseline", result);
      if (this.backend.collectProfile) await this.profileBuild(setup, "baseline", signal);
      this.control = {plan, result};
      this.setup = setup;
      await this.writeContext();
      return {...result, profiles: this.analysis.profileInfo()};
    });
  }
  private async profileBuild(setup: Setup, build: string, signal?: AbortSignal) {
    if (!this.backend.collectProfile) throw new Error("Backend does not support profiling");
    const directory = this.analysis.buildDirectory(build);
    const profile = await this.backend.collectProfile(setup, directory, signal);
    return this.analysis.registerProfile(build, profile);
  }
  async collectProfile(build: string, signal?: AbortSignal) {
    return this.exclusive(async () => {
      if (!this.setup) throw new Error("Establish a baseline before collecting a profile");
      const result = await this.profileBuild(this.setup, build, signal);
      await this.writeContext();
      return result;
    });
  }
  async experiment(method: Method, p: Experiment, proposal: Strategy|{
    scope: Scope;
    diff: string
  }, signal?: AbortSignal) {
    return this.exclusive(async () => {
      if (!this.control || !this.setup || this.explorationComplete)
        throw new Error("Measured baseline and available budget required");
      this.analysis.validate(p.evidence);
      await this.analysis.checkFeedback(p.feedback);
      const parent = p.parent ? this.candidates.get(p.parent) : this.control;
      if (!parent) throw new Error("Unknown measured parent");
      const plan = structuredClone(parent.plan);
      let strategy: Strategy;
      if (typeof proposal === "function") {
        strategy = proposal;
      } else {
        const changed = await this.backend.change(plan, proposal.scope, proposal.diff, signal);
        strategy = async (_parent, sample) => {
          await sample(changed);
        };
      }
      const historyFile = join(this.options.work, "candidates.json");
      let row = this.history.find(
          t => t.status === "blocked" && t.method === method &&
              JSON.stringify(t.proposal) === JSON.stringify(p));
      if (!row) {
        row = {
          id: String(this.history.length + 1).padStart(3, "0"),
          method,
          level: effectiveLevel(parent.plan.level, method),
          proposal: structuredClone(p),
          counted: false,
          status: "pending",
          samples: 0
        };
        await mkdir(join(this.options.work, "trials", row.id));
        this.history.push(row);
      }
      row.status = "pending";
      delete row.error;
      const dir = await mkdtemp(join(this.options.work, "trials", row.id, "attempt-"));
      await save(historyFile, this.history);
      await this.writeContext();
      let winner: Candidate|undefined;
      const setup = this.setup, control = this.control;
      try {
        await strategy(plan, async plan => {
          plan = {...plan, level: row.level};
          signal?.throwIfAborted();
          const sampleDir = join(dir, "sample-" + (++row.samples));
          await mkdir(sampleDir);
          try {
            const result =
                await this.backend.measure(setup, plan, sampleDir, control.result.bundle, signal);
            row.counted = true;
            const build = row.id + "." + row.samples;
            await this.analysis.register(build, result);
            if (!winner || result.ratio < winner.result.ratio)
              winner = {plan: structuredClone(plan), result};
            if (p.feedback) {
              const followup = await this.analysis.follow(build, p.feedback)
                                   .catch(error => ({build, issue: String(error)}));
              (row.feedbackResults ??= []).push(followup);
            }
            return result.ratio;
          } catch (e) {
            if (!(e instanceof Rejected)) throw e;
            row.counted = true;
            row.error = e.message;
            await save(join(sampleDir, "rejection.json"), {error: e.message});
            return undefined;
          } finally {
            await save(historyFile, this.history);
            await this.writeContext();
          }
        }, dir);
        row.status = winner ? "completed" : "failed";
      } catch (e) {
        row.status = row.counted ? "partial" : "blocked";
        row.error = String(e);
      }
      if (winner) {
        row.best = winner.result;
        this.candidates.set(row.id, winner);
        if (winner.result.ratio < (this.best ? this.candidates.get(this.best)!.result.ratio : 1))
          this.best = row.id;
      }
      await save(historyFile, this.history);
      await this.writeContext();
      signal?.throwIfAborted();
      return {trial: row, remaining: this.remaining, best: this.best};
    });
  }
  private async compare(
      setup: Setup, id: string|undefined, directory: string, signal?: AbortSignal) {
    if (!id) return {status: "skipped", reason: "No validated improvement"} as const;
    if (!setup.recipe.stdin || !this.backend.checkCorrectness)
      return {
        status: "unsupported",
        reason: setup.recipe.stdin ? "Unsupported backend" : "No stdin filter in recipe"
      } as const;
    console.error(`Comparing trial ${id} with the control for up to ${correctnessSeconds}s`);
    const start = performance.now();
    const check =
        await this.backend.checkCorrectness(setup, directory, correctnessSeconds * 1000, signal);
    signal?.throwIfAborted();
    const report = {
      method: "differential",
      candidate: id,
      directory: basename(directory),
      budgetSeconds: correctnessSeconds,
      elapsedSeconds: (performance.now() - start) / 1000,
      ...check
    };
    console.error("Differential check:", check.status, check.cases, "cases", check.reason ?? "");
    await save(join(directory, "correctness.json"), report);
    return report;
  }
  async finish(signal?: AbortSignal) {
    return this.exclusive(async () => {
      if (!this.setup || !this.control) throw new Error("Establish a baseline first");
      if (!this.explorationComplete) {
        if (this.budget)
          throw new Error(`USD ${
              this.budget.status().remainingUsd} remains. Continue exploring a measured hypothesis.`);
        throw new Error(`Complete the remaining ${this.remaining} experiment(s) before calling finish`);
      }
      const setup = this.setup;
      const validate = async (c: Candidate, control?: string) => {
        const directory = await mkdtemp(join(this.options.work, "validation-"));
        const result = await this.backend.measure(setup, c.plan, directory, control, signal);
        return {directory, result};
      };
      let validation, id = this.best;
      if (id) {
        try {
          validation = await validate(this.candidates.get(id)!, this.control.result.bundle);
        } catch (e) {
          if (!(e instanceof Rejected)) throw e;
        }
      }
      if (!validation || validation.result.ratio >= 1) {
        id = undefined;
        validation = await validate(this.control);
      }
      const elapsedSeconds = (performance.now() - this.startedAt) / 1000;
      const correctness = await this.compare(setup, id, validation.directory, signal);
      if (correctness.status === "failed" || correctness.status === "inconclusive") {
        id = undefined;
        validation = await validate(this.control);
      }
      const {result} = validation;
      const summary = {
        objective: this.options.objective,
        backend: this.backend.name,
        candidate: id ?? null,
        experiments: this.history.filter(t => t.counted).length,
        elapsedSeconds,
        correctness,
        exposures: this.exposures.length ? this.exposures : undefined,
        budget: this.budget?.status(),
        level: id ? this.candidates.get(id)!.plan.level : "baseline",
        baseline: result.baseline,
        measured: result.candidate,
        ratio: result.ratio,
        validation: "passed"
      };
      await this.analysis.register("validation", result);
      const output = this.options.output;
      await mkdir(dirname(output), {recursive: true});
      const staging = await mkdtemp(join(dirname(output), ".compiler-agent-"));
      try {
        await cp(result.bundle, staging, {recursive: true});
        await save(join(staging, "result.json"), summary);
        await this.writeContext(summary);
        await copyFile(
            join(this.options.work, "shared-context.md"), join(staging, "shared-context.md"));
        const history = structuredClone(this.history);
        for (const trial of history) {
          delete trial.proposal.evidence;
          delete trial.proposal.feedback;
          delete trial.feedbackResults;
          if (trial.best) delete trial.best.analysis;
        }
        await save(join(staging, "candidates.json"), history);
        if (await stat(output).then(() => true, e => e.code === "ENOENT" ? false : Promise.reject(e)))
          throw new Error("Output already exists");
        await rename(staging, output);
      } finally {
        await rm(staging, {recursive: true, force: true});
      }
      this.finished = true;
      this.best = id;
      return {...summary, output};
    });
  }
  async evidence(path: string) {
    const file = await realpath(resolve(this.options.work, path));
    if (!contained(this.options.work, file) || !(await stat(file)).isFile())
      throw new Error("Expected a session evidence file");
    return file;
  }
  async inspect(area: string, path: string, offset = 0) {
    const base = ({
      project: this.options.project,
      evidence: this.options.work,
      compiler: this.compiler.snapshot ?? this.compiler.source
    } as Record<string, string|undefined>)[area];
    if (!base) throw new Error("Unknown or unavailable area");
    const target = await realpath(resolve(base, path));
    if (!contained(base, target)) throw new Error("Path escapes area");
    const info = await stat(target);
    if (info.isDirectory()) return (await readdir(target)).sort().slice(offset, offset + 200);
    if (!info.isFile()) throw new Error("Expected a regular file");
    const f = await open(target);
    try {
      const b = Buffer.alloc(16000);
      const r = await f.read(b, 0, b.length, offset);
      return b.subarray(0, r.bytesRead).toString();
    } finally {
      await f.close();
    }
  }
}
