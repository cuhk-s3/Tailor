import {metricDelta, relateFunctions, type Selection} from "./relations.ts";
import {parseProfile, type Profile} from "./profile.ts";
import {createHash} from "node:crypto";
import {mkdir, readFile, realpath, rename, writeFile} from "node:fs/promises";
import {basename, dirname, join, relative, resolve} from "node:path";
import {contained} from "./paths.ts";
import type {Measurement} from "./compiler/customization.ts";

export interface Feedback {
  report: string;
  symbol: string;
  feature: string;
  prediction: string
}
export interface Unit {
  id: string;
  source: string;
  digest?: string;
  target: string;
  cpu: string;
  features: string[];
  pipeline?: string
}
function sameUnit(a: Unit, b: Unit) {
  return !!a.digest && a.digest === b.digest && a.source === b.source && a.target === b.target &&
      a.cpu === b.cpu && JSON.stringify(a.features) === JSON.stringify(b.features);
}
export interface Followup {
  build: string;
  report?: string;
  observed?: Record<string, number>;
  issue?: string
}
export interface Decision {
  pass: string;
  name: string;
  kind: string;
  location?: string;
  args: Record<string, string>[]
}
export interface FunctionEvidence {
  symbol: string;
  decisions: Decision[];
  machine: Decision[];
  metrics: Record<string, number>;
  opcodes: Record<string, number>
}
export interface Report {
  functions: FunctionEvidence[];
  artifacts: string[];
  issues: string[]
}
export interface AnalysisProvider {
  units(directory: string, project: string): Promise<Unit[]>;
  symbols?(directory: string, unit: Unit, signal?: AbortSignal): Promise<Set<string>>;
  collect(directory: string, unit: Unit): Promise<Report>;
  importFile?(file: string): Promise<Report|undefined>;
}
interface Build {
  id: string;
  directory: string;
  value: number;
  paired?: string
}
interface Diagnostic {
  report: string;
  view: string;
  costKind?: string;
  tool: string;
  replay: boolean;
  symbol?: string;
  origin: string;
  path: string
}
interface Snapshot {
  id: string;
  origin: string;
  path: string;
  report?: string;
  issue?: string
}
interface Entry {
  id: string;
  build: string;
  unit: Unit;
  path: string;
  paired?: string
}
function page<T>(items: T[], offset = 0, limit = 50) {
  return {total: items.length, items: items.slice(offset, offset + limit)};
}
export function deltas(current: FunctionEvidence[], prior: FunctionEvidence[]) {
  const previous = new Map(prior.map(f => [f.symbol, f]));
  const changes = current.map(f => {
    const old = previous.get(f.symbol);
    previous.delete(f.symbol);
    return {
      symbol: f.symbol,
      presence: old ? "both" : "candidate-only",
      metrics: metricDelta(f, old)
    };
  });
  return [
    ...changes,
    ...Array.from(previous.keys(), symbol => ({symbol, presence: "control-only", metrics: {}}))
  ];
}
export class SharedAnalysis {
  private readonly profiles = new Map<string, {profile: Profile; path: string; imported: boolean}>();
  private readonly builds = new Map<string, Build>();
  private readonly symbols = new Map<string, Set<string>>();
  private readonly reports = new Map<string, Entry>();
  private readonly inputs: Snapshot[] = [];
  private readonly diagnostics = new Map<string, Diagnostic>();
  private readonly work: string;
  private readonly project: string;
  private readonly provider?: AnalysisProvider;
  private readonly conditions?: {backend: string; compilerVersion: string; objective: string};
  constructor(work: string, project: string, provider?: AnalysisProvider, conditions?: {
    backend: string; compilerVersion: string; objective: string
  }) {
    this.conditions = conditions;
    this.work = work;
    this.project = project;
    this.provider = provider;
  }
  profileInfo() {
    return Array.from(
        this.profiles,
        ([id, {profile: p, path, imported}]) => ({
          path,
          imported,
          build: p.build,
          id,
          metric: p.metric,
          source: p.source,
          project: p.project,
          compilerRevision: p.compilerRevision,
          issue: p.issue,
          symbols: p.rows.length,
          samples: p.metric === "cpu-samples" ? p.rows.reduce((sum, r) => sum + r.value, 0) : undefined
        }));
  }
  profileRows(id: string, symbol?: string, offset = 0) {
    const profile = this.profiles.get(id)?.profile;
    if (!profile) throw new Error("Unknown profile: " + id);
    return page(symbol ? profile.rows.filter(r => r.symbol === symbol) : profile.rows, offset);
  }
  async registerProfile(build: string, profile: Profile) {
    let stem = build;
    for (let n = 2; this.profiles.has(stem + "-profile"); n++) stem = build + "-" + n;
    const id = stem + "-profile", path = stem + ".profile.json";
    profile = {...profile, build, rows: profile.rows.toSorted((a, b) => b.value - a.value)};
    await this.put(path, profile);
    this.profiles.set(id, {profile, path, imported: false});
    await this.flush();
    const info = this.profileInfo().find(entry => entry.id === id)!;
    return {...info, top: profile.rows.slice(0, 10)};
  }
  buildDirectory(id: string) {
    const build = this.builds.get(id);
    if (!build) throw new Error("Unknown measured build: " + id);
    return build.directory;
  }
  private async put(path: string, data: unknown) {
    const file = join(this.work, path);
    await writeFile(file + ".tmp", JSON.stringify(data, null, 2));
    await rename(file + ".tmp", file);
  }
  summary() {
    const recent = (ids: Iterable<string>) => {
      const all = Array.from(ids);
      return {total: all.length, recent: all.slice(-5)};
    };
    return {
      inputs: recent(this.inputs.map(i => i.id)),
      builds: recent(this.builds.keys()),
      profiles: recent(this.profiles.keys()),
      reports: recent(this.reports.keys()),
      diagnostics: recent(this.diagnostics.keys())
    };
  }
  manifest() {
    return {
      work: this.work,
      conditions: this.conditions,
      inputs: this.inputs,
      profiles: this.profileInfo(),
      builds: [...this.builds.values()].map(
          ({directory, ...b}) => ({...b, directory: relative(this.work, directory)})),
      diagnostics: Array.from(this.diagnostics, ([id, detail]) => ({id, ...detail})),
      reports: [...this.reports.values()]
    };
  }
  private flush() {
    return this.put("analysis/index.json", this.manifest());
  }
  async initialize(origins: string[]) {
    await mkdir(join(this.work, "analysis"));
    for (const [i, origin] of origins.entries()) {
      const id = "input-" + i, path = join("inputs", i + "-" + basename(origin)),
            item: Snapshot = {id, path, origin};
      try {
        if (origin.endsWith(".profile.json")) {
          const profile = parseProfile(await readFile(join(this.work, path), "utf8"));
          profile.rows.sort((a, b) => b.value - a.value);
          this.profiles.set(id, {profile, path, imported: true});
        }
        const report = await this.provider?.importFile?.(join(this.work, path));
        if (report) {
          item.report = join("analysis", id + ".json");
          await this.put(item.report, report);
        }
      } catch (e) {
        item.issue = String(e);
      }
      this.inputs.push(item);
    }
    await this.flush();
  }
  async register(id: string, m: Measurement) {
    if (!m.analysis) return;
    const paired = m.analysis.candidate ? id + ".control" : undefined;
    const add = async (key: string, directory: string, value: number, control?: string) => {
      const dir = await realpath(directory);
      if (!contained(this.work, dir)) throw new Error("Analysis directory escapes session");
      this.builds.set(key, {id: key, directory: dir, value, paired: control});
    };
    if (paired) await add(paired, m.analysis.control, m.baseline);
    await add(id, m.analysis.candidate ?? m.analysis.control, m.candidate, paired);
    await this.flush();
  }
  functionDiff(id: string) {
    const diff = this.diagnostics.get(id);
    if (diff?.view !== "ir_diff" || !diff.symbol)
      throw new Error("Expected an ir_diff evidence ID collected with symbol");
    return diff;
  }
  async registerDiagnostic(detail: Diagnostic) {
    this.captured(detail.report);
    const id = basename(dirname(detail.path));
    this.diagnostics.set(id, detail);
    await this.flush();
    return id;
  }
  validate(ids: string[] = []) {
    for (const id of ids)
      if (!this.inputs.some(i => i.id === id) && !this.reports.has(id) && !this.profiles.has(id) &&
          !this.diagnostics.has(id))
        throw new Error("Unknown shared evidence: " + id);
  }
  async checkFeedback(f?: Feedback) {
    if (!f) return;
    this.validate([f.report]);
    const view = await this.view(f.report, f.symbol);
    if (!view.function && !view.controlFunction)
      throw new Error("Feedback symbol is missing from the cited report");
  }
  private async matchingUnit(build: string, unit: Unit) {
    const b = this.build(build);
    const matches = (await this.provider!.units(b.directory, this.project))
                        .filter(candidate => sameUnit(candidate, unit));
    return matches.length === 1 ? matches[0] : undefined;
  }
  async follow(build: string, f: Feedback): Promise<Followup> {
    const cited = this.reports.get(f.report);
    if (!cited) return {build, issue: "External input has no verified translation-unit identity"};
    const match = await this.matchingUnit(build, cited.unit);
    if (!match || !(await this.matchingUnit(cited.build, cited.unit)))
      return {build, issue: "No unique translation unit matching cited evidence"};
    const result = await this.analyze(build, match.id, f.symbol);
    return {
      build,
      report: result.id,
      observed: result.function?.metrics,
      issue: result.function ? undefined : "No candidate records for the cited symbol"
    };
  }
  private build(id: string) {
    const b = this.builds.get(id);
    if (!b || !this.provider) throw new Error("Build has no registered analysis: " + id);
    return b;
  }
  async projectFiles(files: string[]) {
    const baseline = this.build("baseline");
    const units = await this.provider!.units(baseline.directory, this.project);
    const measured = new Set(units.map(u => u.source));
    const paths = files.map(file => file.replace(/^\{project\}\//, ""));
    for (const path of paths)
      if (!measured.has("{project}/" + path))
        throw new Error("Expected a project source captured in the baseline: " + path);
    if (!paths.length || new Set(paths).size !== paths.length)
      throw new Error("Expected distinct baseline source files");
    return paths;
  }
  async catalog(build?: string, offset = 0) {
    if (!build) {
      const m = this.manifest();
      return {
        summary: "shared-context.md",
        profiles: m.profiles,
        conditions: m.conditions,
        inputs: page(m.inputs, offset),
        builds: page(m.builds, offset),
        reports: page(m.reports, offset),
        diagnostics: page(m.diagnostics, offset)
      };
    }
    const b = this.build(build);
    return {
      build,
      paired: b.paired,
      units: page(await this.provider!.units(b.directory, this.project), offset)
    };
  }
  async projectReport(build: string, file: string) {
    const source = "{project}/" + file.replace(/^\{project\}\//, "");
    const b = this.build(build);
    const units = await this.provider!.units(b.directory, this.project);
    const matches = units.filter(u => u.source === source);
    if (matches.length !== 1)
      throw new Error(
          `Expected one captured unit for ${file} in ${build}, found ${matches.length}`);
    return (await this.analyze(build, matches[0].id)).id;
  }
  savedIR(report: string) {
    return Array.from(this.diagnostics.values()).find(d => d.report === report && d.view === "ir");
  }
  captured(id: string) {
    const entry = this.reports.get(id);
    if (!entry) throw new Error("Select a collected build report");
    return {directory: this.build(entry.build).directory, unit: entry.unit};
  }
  private async unitSymbols(build: Build, unit: Unit, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const key = build.id + "/" + unit.id;
    let names = this.symbols.get(key);
    if (!names) {
      const provider = this.provider!;
      names = provider.symbols ?
          await provider.symbols(build.directory, unit, signal) :
          new Set((await provider.collect(build.directory, unit)).functions.map(f => f.symbol));
      this.symbols.set(key, names);
    }
    return names;
  }
  async queryFunctions(
      options: {
        build?: string;
        profile?: string;
        file?: string;
        symbol?: string;
        offset?: number;
        limit?: number
      },
      signal?: AbortSignal) {
    const info = this.profileInfo();
    const profile = options.profile ?
        info.find(p => p.id === options.profile) :
        info.findLast(p => !p.imported && p.build === (options.build ?? "baseline"));
    if (options.profile && !profile) throw new Error("Unknown profile: " + options.profile);
    const build =
        this.build(options.build ?? (profile?.imported ? undefined : profile?.build) ?? "baseline");
    if (profile && !profile.imported && profile.build !== build.id)
      throw new Error("Profile belongs to a different measured build: " + profile.build);
    const units = (await this.provider!.units(build.directory, this.project))
                      .filter(u => u.source.startsWith("{project}/"));
    const file = options.file?.replace(/^\{project\}\//, "");
    if (file && !units.some(u => u.source === "{project}/" + file))
      throw new Error("No captured project unit for " + file);
    type Location = { unit: string; file: string };
    const locations = new Map<string, Location[]>();
    for (const unit of units) {
      const location = {unit: unit.id, file: unit.source.slice("{project}/".length)};
      for (const name of await this.unitSymbols(build, unit, signal)) {
        if (options.symbol && name !== options.symbol) continue;
        const list = locations.get(name);
        if (list)
          list.push(location);
        else
          locations.set(name, [location]);
      }
    }
    // Keep all name matches visible even when the caller narrows discovery to one file.
    if (file)
      for (const [name, list] of locations)
        if (!list.some(l => l.file === file)) locations.delete(name);
    const rows: {symbol: string; matchingUnits: Location[]; image?: string; value?: number}[] = [];
    const observed = new Set<string>();
    if (profile)
      for (const row of this.profiles.get(profile.id)!.profile.rows) {
        const matchingUnits = locations.get(row.symbol);
        if (matchingUnits) {
          rows.push({...row, matchingUnits});
          observed.add(row.symbol);
        }
      }
    for (const symbol of Array.from(locations.keys()).sort())
      if (!observed.has(symbol)) rows.push({symbol, matchingUnits: locations.get(symbol)!});
    return {build: build.id, profile, ...page(rows, options.offset, options.limit ?? 10)};
  }
  async lookup(symbol: string, offset = 0, signal?: AbortSignal) {
    const matches = [];
    for (const entry
             of [...this.inputs.map(i => ({id: i.id, path: i.report, source: i.origin})),
                 ...Array.from(
                     this.reports.values(), e => ({id: e.id, path: e.path, source: e.unit.source}))]) {
      if (!entry.path) continue;
      const report: Report = JSON.parse(await readFile(join(this.work, entry.path), "utf8"));
      const row = report.functions.find(f => f.symbol === symbol);
      if (row)
        matches.push({
          id: entry.id,
          source: entry.source,
          metrics: row.metrics,
          decisions: row.decisions.length,
          machine: row.machine.length
        });
    }
    const indexed = new Set(Array.from(this.reports.values(), r => r.build + "/" + r.unit.id));
    if (this.provider?.symbols)
      for (const b of this.builds.values()) {
        for (const unit of await this.provider.units(b.directory, this.project)) {
          signal?.throwIfAborted();
          const key = b.id + "/" + unit.id;
          if (indexed.has(key)) continue;
          const names = await this.unitSymbols(b, unit, signal);
          if (names.has(symbol)) matches.push({build: b.id, unit: unit.id, source: unit.source});
        }
      }
    return page(matches, offset);
  }
  private describe(build: string, symbol: string, report?: string) {
    const profiles = this.profileInfo()
                         .filter(p => !p.imported && p.build === build)
                         .map(p => ({
                                id: p.id,
                                metric: p.metric,
                                samples: p.samples,
                                issue: p.issue,
                                imageMatches: this.profileRows(p.id, symbol)
                              }));
    const diagnostics = Array.from(this.diagnostics, ([id, d]) => ({id, ...d}))
                            .filter(d => d.report === report && (!d.symbol || d.symbol === symbol));
    return {build, report, objectiveValue: this.build(build).value, profiles, diagnostics};
  }
  private async reference(entry: Entry, id: string) {
    if (entry.id === id) throw new Error("Choose two distinct report IDs");
    const prior = this.reports.get(id);
    if (!prior || !sameUnit(entry.unit, prior.unit) ||
        !(await this.matchingUnit(entry.build, entry.unit)) ||
        !(await this.matchingUnit(prior.build, prior.unit)))
      throw new Error("Expected two measured reports with uniquely matching source and target");
    const report: Report = JSON.parse(await readFile(join(this.work, prior.path), "utf8"));
    return {prior, report};
  }
  async view(id: string, symbol?: string, offset = 0, options: Selection = {}) {
    const file = this.reports.get(id)?.path ?? this.inputs.find(i => i.id === id)?.report;
    if (!file) throw new Error("No structured report for " + id);
    const report = JSON.parse(await readFile(join(this.work, file), "utf8"));
    const rows = report.functions as FunctionEvidence[];
    const row = symbol ? rows.find(f => f.symbol === symbol) : undefined;
    const controlRow: FunctionEvidence|undefined =
        symbol && report.controlFunctions?.find((f: FunctionEvidence) => f.symbol === symbol);
    const entry = this.reports.get(id);
    if ((options.compareTo || options.location || options.query) && (!symbol || !entry))
      throw new Error("Select a measured report and symbol for joint analysis");
    let joint;
    if (symbol && entry) {
      const other = options.compareTo ? await this.reference(entry, options.compareTo) : undefined;
      const reference = other ? other.report.functions.find(f => f.symbol === symbol) : controlRow;
      const paired = report.comparison;
      joint = {
        symbol,
        current: this.describe(entry.build, symbol, id),
        reference: other ? this.describe(other.prior.build, symbol, other.prior.id) :
            paired       ? this.describe(paired.build, symbol) :
                           undefined,
        referenceIssues: other ? other.report.issues : paired?.issues,
        ...relateFunctions(row, reference, options, offset)
      };
    }
    const detail = (r?: FunctionEvidence) => r && {
      symbol: r.symbol,
      metrics: r.metrics,
      opcodes: page(Object.entries(r.opcodes), offset),
      decisions: page(r.decisions, offset),
      machine: page(r.machine, offset)
    };
    const relatedInputs = [];
    if (symbol)
      for (const input of this.inputs) {
        if (!input.report || input.id === id) continue;
        const imported: Report = JSON.parse(await readFile(join(this.work, input.report), "utf8"));
        if (imported.functions.some(f => f.symbol === symbol)) relatedInputs.push(input.id);
      }
    return {
      id,
      path: file,
      build: report.build,
      unit: report.unit,
      conditions: report.build ? this.conditions : undefined,
      artifacts: report.artifacts,
      issues: report.issues,
      comparison: report.comparison,
      relatedInputs,
      joint,
      functions: symbol ? undefined :
                          page(
                              rows.map(f => ({
                                         symbol: f.symbol,
                                         metrics: f.metrics,
                                         decisions: f.decisions.length,
                                         machine: f.machine.length
                                       })),
                              offset),
      function: detail(row),
      controlFunction: detail(controlRow),
      changes: report.changes &&
          page(report.changes.filter((c: {symbol: string}) => !symbol || c.symbol === symbol),
               offset)
    };
  }
  async analyze(
      buildId: string, unitId: string, symbol?: string, offset = 0, options: Selection = {}) {
    const build = this.build(buildId), provider = this.provider!;
    const units = await provider.units(build.directory, this.project);
    const unit = units.find(u => u.id === unitId);
    if (!unit) throw new Error("Unknown unit in " + buildId);
    const id =
        "report-" + createHash("sha256").update(buildId + "/" + unitId).digest("hex").slice(0, 16);
    if (!this.reports.has(id)) {
      const report = await provider.collect(build.directory, unit);
      const sources = (b: Build, r: Report) =>
          r.artifacts.map(p => relative(this.work, resolve(b.directory, p)));
      let comparison, changes, controlFunctions;
      if (build.paired) {
        const control = this.build(build.paired);
        const matches =
            (await provider.units(control.directory, this.project)).filter(u => sameUnit(u, unit));
        if (matches.length === 1 && units.filter(u => sameUnit(u, unit)).length === 1) {
          const prior = await provider.collect(control.directory, matches[0]);
          controlFunctions = prior.functions;
          changes = deltas(report.functions, prior.functions);
          comparison = {
            build: control.id,
            unit: matches[0].id,
            controlValue: control.value,
            candidateValue: build.value,
            artifacts: sources(control, prior),
            issues: prior.issues
          };
        } else
          report.issues.push("No unique paired translation unit with matching source and target");
      }
      const path = join("analysis", id + ".json");
      await this.put(path, {
        build: buildId,
        unit,
        ...report,
        artifacts: sources(build, report),
        comparison,
        changes,
        controlFunctions
      });
      this.reports.set(id, {id, build: buildId, unit, path, paired: comparison?.build});
      await this.flush();
    }
    return this.view(id, symbol, offset, options);
  }
}
