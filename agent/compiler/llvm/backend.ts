import {collectProfile} from "./profile.ts";
import {llvmAnalysis} from "./remarks.ts";
import {mkdir, readFile} from "node:fs/promises";
import {isolated} from "./sandbox.ts";
import {dirname, join, resolve} from "node:path";
import {command, CommandError} from "./process.ts";
import {fileURLToPath} from "node:url";
import {measure} from "./evaluate.ts";
import {discover} from "./build.ts";
import {type Toolchain, type CustomizationBackend, type Domain, type Setup, type ParameterSettings, type Region, IncompatibleParameters, validateValue} from "../customization.ts";
import {scopedDiff} from "./source.ts";

import {parseOptions, parameterArgs} from "./options.ts";
const greedy = [
  "split-spill-mode", "greedy-regclass-priority-trumps-globalness",
  "regalloc-eviction-max-interference-cutoff", "enable-local-reassign"
];
// Only production optimization passes are candidates for configuration-level tuning.
const loops = ["loop-rotate", "loop-deletion", "loop-unroll-full", "indvars", "loop-idiom"];
const supportedPasses: Record < string, string[] >= {
  module: [
    "default<O1>", "default<O2>", "default<O3>", "default<Os>", "default<Oz>", "globalopt", "globaldce",
    "ipsccp", "constmerge", "deadargelim", "always-inline"
  ],
  cgscc: ["inline", "argpromotion", "function-attrs"],
  function: [
    "sroa", "mem2reg", "instcombine", "aggressive-instcombine", "simplifycfg", "early-cse", "gvn",
    "newgvn", "dse", "adce", "sccp", "reassociate", "jump-threading", "loop-simplify", "lcssa",
    "loop-vectorize", "slp-vectorizer", "loop-unroll", "tailcallelim"
  ],
  loop: loops,
  "loop-mssa": [...loops, "licm"],
};
const costFunctions = {
  "x86-outlining-cost":
      {file: "llvm/lib/Target/X86/X86InstrInfo.cpp", symbol: "X86InstrInfo::getOutliningCandidateInfo"},
  "ir-outlining-cost":
      {file: "llvm/lib/Transforms/IPO/IROutliner.cpp", symbol: "IROutliner::findCostBenefit"},
  "spill-weight":
      {file: "llvm/lib/CodeGen/CalcSpillWeights.cpp", symbol: "VirtRegAuxInfo::weightCalcHelper"}
};
const heuristicFunctions: Record<string, string> =
    Object.fromEntries(Object.entries(costFunctions).map(([name, entry]) => [name, entry.symbol]));
const heuristics: Record < string, string[] >= {
  ...Object.fromEntries(Object.entries(costFunctions).map(([name, entry]) => [name, [entry.file]])),
  inlining: ["llvm/lib/Analysis/InlineCost.cpp", "llvm/lib/Analysis/InlineAdvisor.cpp"],
  "allocation-priority": ["llvm/lib/CodeGen/RegAllocPriorityAdvisor.cpp"],
  eviction: ["llvm/lib/CodeGen/RegAllocEvictionAdvisor.cpp"],
  "target-cost": [
    "llvm/include/llvm/CodeGen/BasicTTIImpl.h", "llvm/lib/Target/AArch64/AArch64TargetTransformInfo.cpp",
    "llvm/lib/Target/X86/X86TargetTransformInfo.cpp",
    "llvm/lib/Target/RISCV/RISCVTargetTransformInfo.cpp"
  ],
};
const regions: Record < Region, string[] >= {
  "middle-end": [
    "llvm/lib/Analysis/", "llvm/lib/Transforms/", "llvm/lib/Passes/", "llvm/include/llvm/Analysis/",
    "llvm/include/llvm/Transforms/", "llvm/include/llvm/Passes/"
  ],
  "back-end": [
    "llvm/lib/CodeGen/", "llvm/lib/Target/", "llvm/include/llvm/CodeGen/", "llvm/include/llvm/Target/"
  ],
};
export async function openLLVM(
    source = fileURLToPath(new URL("../../../third_party/llvm-project", import.meta.url)),
    cache = process.env.COMPILER_AGENT_LLVM_CACHE ??
        fileURLToPath(new URL("../../../.deps/llvm", import.meta.url))) {
  const compiler = await discover(source, resolve(cache));
  const [driver, frontend, help, registry] = await Promise.all([
    command([compiler.executable, "--help-hidden"], {captureLimit: Infinity}),
    command([compiler.executable, "-cc1", "--help"], {captureLimit: Infinity}),
    command(
        [
          compiler.executable, "-x", "c", "-c", "/dev/null", "-o", "/dev/null", "-mllvm", "--help-hidden"
        ],
        {captureLimit: Infinity}),
    command([join(dirname(compiler.executable), "opt"), "--print-passes"]).catch(e => {
      if (e.code !== "ENOENT") throw e;
      return {out: ""};
    })
  ]);
  const registered = new Set(
      registry.out.split("\n").filter(line => /^\s+/.test(line)).map(line => line.trim().split("<")[0]));
  const opt = join(dirname(compiler.executable), "opt");
  const aliases = [...supportedPasses.module.filter(name => name.startsWith("default<")),
                   "instcombine<no-verify-fixpoint>"];
  if (registry.out) {
    await Promise.all(aliases.map(async name => {
      try {
        await command([opt, "-passes=" + name, "-disable-output", "-"], {input: "; probe\n"});
        registered.add(name);
      } catch (error) {
        if (!(error instanceof CommandError)) throw error;
      }
    }));
  }
  const parameters = {
    ...parseOptions("driver", driver.out + driver.err),
    ...parseOptions("frontend", frontend.out + frontend.err),
    ...parseOptions("llvm", help.out + help.err)
  };
  const passes = Object.fromEntries(Object.entries(supportedPasses).map(
      ([scope, names]) => [scope, names.filter(name => registered.has(name))]));
  if (registered.has("instcombine<no-verify-fixpoint>"))
    passes.function.push("instcombine<no-verify-fixpoint>");
  return llvmBackend(compiler, parameters, passes);
}
export function llvmBackend(
    compiler: Toolchain, parameters: Record<string, Domain> = {},
    passes = supportedPasses): CustomizationBackend {
  // The default check leaves a complete compiler even on hosts without incremental LLVM builds.
  const prepared = new WeakMap<Setup, Map<string, string>>();
  return {
    name: "LLVM",
    analysis: llvmAnalysis,
    collectProfile,
    compiler,
    measure(setup, plan, directory, control, signal) {
      return measure(setup, plan, directory, control, signal, prepared.get(setup)?.get(plan.patch));
    },
    async exposeParameters(setup, parent, exposure, directory, control, signal) {
      const existing = {...parameters, ...parent.exposedParameters};
      const names = new Set<string>();
      for (const {name} of exposure.options) {
        if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name) || Object.hasOwn(existing, name) || names.has(name))
          throw new Error("Expected a distinct new LLVM option: " + name);
        names.add(name);
      }
      const patch = await scopedDiff(
          compiler, parent.patch, exposure.diff,
          (path, created) => !created && exposure.files.includes(path) &&
              /^llvm\/(lib|include)\/.*\.(cpp|h|inc)$/.test(path),
          signal);
      const plan = {...parent, patch, exposedParameters: {...parent.exposedParameters}};
      const result = await measure(setup, plan, directory, control, signal);
      const clang = join(directory, "candidate/compile/llvm-build/bin/clang");
      const probe = join(directory, "option-probe");
      await mkdir(probe);
      const args = [clang, "-x", "c", "-c", "/dev/null", "-o", "/dev/null"];
      // Redirect the complete hidden help to a file: the process runner bounds captured output.
      const helpFile = join(directory, "options.log");
      await isolated([...args, "-mllvm", "--help-hidden"], probe, probe, helpFile, signal);
      const catalog = parseOptions("llvm", await readFile(helpFile, "utf8"));
      const defaults: Record<string, number|boolean> = {};
      for (const {name, defaultValue} of exposure.options) {
        const domain = catalog[name];
        if (!domain) throw new Error("Patched compiler did not advertise LLVM option: " + name);
        plan.exposedParameters[name] = domain;
        defaults[name] = defaultValue;
      }
      const explicit = join(directory, "explicit-defaults");
      await mkdir(explicit);
      const withDefaults =
          await measure(setup, this.configure(plan, defaults), explicit, control, signal, clang);
      if (setup.objective === "code-size" && result.candidate !== withDefaults.candidate)
        throw new Error(
            "Explicit option defaults changed the text size compared with the unset options");
      const cache = prepared.get(setup) ?? new Map<string, string>();
      cache.set(patch, clang);
      prepared.set(setup, cache);
      return {plan, result};
    },
    baseline: objective => ({
      level: "baseline",
      parameters: {},
      patch: "",
      flags: [objective === "code-size" ? "-Oz" : "-O3"]
    }),
    parameters,
    passes,
    heuristics,
    heuristicFunctions,
    regions,
    configure(parent, values, files) {
      if (!Object.keys(values).length) throw new Error("Supply at least one parameter");
      const domains =
          parent.exposedParameters ? {...parameters, ...parent.exposedParameters} : parameters;
      for (const [key, value] of Object.entries(values)) validateValue(domains, key, value);
      function update(previous: ParameterSettings, global?: ParameterSettings) {
        const settings = {...previous};
        if (greedy.some(key => Object.hasOwn(values, key))) {
          const inherited = settings.regalloc ?? global?.regalloc;
          const allocator = Array.isArray(inherited) ? inherited.at(-1)?.split("=").at(-1) : inherited;
          if ((values.regalloc ?? allocator ?? "greedy") !== "greedy")
            throw new IncompatibleParameters("Selected policy requires greedy allocation");
          settings.regalloc = parameterArgs(parameters.regalloc, "greedy");
        }
        if (values.regalloc && values.regalloc !== "greedy") {
          for (const key of greedy) {
            if (global)
              settings[key] = [];
            else
              delete settings[key];
          }
        }
        for (const [key, value] of Object.entries(values)) {
          delete settings[key];
          settings[key] = parameterArgs(domains[key], value);
        }
        return settings;
      }
      if (!files) return {...parent, parameters: update(parent.parameters)};
      const fileParameters = parent.fileParameters ?? {};
      const changed = Object.fromEntries(files.map(
          file =>
              [file,
               update(
                   Object.hasOwn(fileParameters, file) ? fileParameters[file] : {},
                   parent.parameters)]));
      return {...parent, fileParameters: {...fileParameters, ...changed}};
    },
    pipeline(stages) {
      if (!stages.length) throw new Error("Expected a nonempty pass order");
      return stages
          .map(({scope, passes: order}) => {
            if (!Object.hasOwn(passes, scope) || !order.length ||
                order.some(p => !passes[scope].includes(p)))
              throw new Error(
                  "Unsupported optimization pass or scope: " + scope + "(" + order.join(",") + ")");
            const body = order.join(",");
            if (scope === "module") return body;
            const group = scope + "(" + body + ")";
            return scope.startsWith("loop") ? "function(" + group + ")" : group;
          })
          .join(",");
    },
    async change(parent, scope, delta, signal) {
      if ("heuristic" in scope && !Object.hasOwn(heuristics, scope.heuristic))
        throw new Error("Unknown heuristic");
      const patch = await scopedDiff(compiler, parent.patch, delta, (path, addOrDelete) => {
        if ("functionTarget" in scope)
          return !addOrDelete && path === "llvm/lib/Passes/PassBuilderPipelines.cpp";
        if ("heuristic" in scope) return !addOrDelete && heuristics[scope.heuristic].includes(path);
        return regions[scope.region].some(prefix => path.startsWith(prefix)) &&
            /(?:\.(?:cpp|c|h|hpp|inc|td|def)|\/CMakeLists\.txt)$/.test(path);
      }, signal, "heuristic" in scope ? heuristicFunctions[scope.heuristic] : undefined);
      if ("functionTarget" in scope) {
        const {file, symbol} = scope.functionTarget;
        const previous = parent.functionTargets ?? {};
        const symbols = Object.hasOwn(previous, file) ? previous[file] : [];
        return {
          ...parent,
          patch,
          filePipelines: {...parent.filePipelines, [file]: null},
          functionTargets: {...previous, [file]: [...new Set([...symbols, symbol])]}
        };
      }
      return {...parent, patch};
    },
  };
}
