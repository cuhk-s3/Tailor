import {access, mkdir, mkdtemp, readFile, realpath, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

import {type CustomizationBackend, type Domain, type Frontend, IncompatibleParameters, type ParameterSettings, type Region, type Setup, type Toolchain, validateValue} from "../customization.ts";

import {discover} from "./build.ts";
import {measure} from "./evaluate.ts";
import {checkCorrectness} from "./correctness.ts";
import {parameterArgs, parseOptions} from "./options.ts";
import {command, CommandError} from "./process.ts";
import {collectProfile} from "./profile.ts";
import {llvmAnalysis} from "./remarks.ts";
import {rustLibrary, rustLoader} from "./rust.ts";
import {isolated} from "./sandbox.ts";
import {scopedDiff} from "./source.ts";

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
export async function openRust(source?: string, executable?: string) {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new Error("The Rust LLVM adapter requires the x86_64 Linux distribution");
  const checkout = fileURLToPath(new URL("../../../third_party/rust", import.meta.url));
  const rustc = await realpath(executable ?? (await command(["rustup", "which", "rustc"])).out.trim());
  const version = (await command([rustc, "-vV"])).out;
  const release = /^release: (.+)$/m.exec(version)?.[1];
  const commit = /^commit-hash: (.+)$/m.exec(version)?.[1];
  if (!release || !commit ||
      commit !== (await command(["git", "-C", checkout, "rev-parse", "HEAD"])).out.trim())
    throw new Error("Select the rustc distribution built from the pinned third_party/rust commit");
  const llvm = /^LLVM version: (\d+\.\d+)/m.exec(version)?.[1];
  if (!llvm) throw new Error("Missing rustc LLVM version");
  const suffix = "-rust-" + release + "-stable", library = "libLLVM.so." + llvm + suffix;
  const cargo = join(dirname(rustc), "cargo");
  await access(cargo);
  await access(join(dirname(dirname(rustc)), "lib", library));
  return openLLVM(
      source ?? join(checkout, "src/llvm-project"), undefined,
      {kind: "rustc", rustc, cargo, library, suffix});
}

export async function openTriton(source: string|undefined, python: string) {
  const checkout = fileURLToPath(new URL("../../../third_party/triton", import.meta.url));
  const version = (await readFile(join(checkout, "python/triton/__init__.py"), "utf8"))
                      .match(/^__version__ = '([^']+)'/m)
                      ?.[1];
  // Resolve through Python itself to preserve the virtual environment in the shebang.
  const probe = await command(
      [python, "-c", "import sys,triton; print(sys.executable, triton.__version__, sep='\\n')"]);
  const [executable, installed] = probe.out.trim().split("\n");
  if (!version || installed !== version)
    throw new Error("Install the pinned Triton distribution " + version);
  const revision = (await readFile(join(checkout, "cmake/llvm-hash.txt"), "utf8")).trim();
  source ??= fileURLToPath(new URL("../../../.deps/triton/llvm-source", import.meta.url));
  if ((await command(["git", "-C", source, "rev-parse", "HEAD"])).out.trim() !== revision)
    throw new Error("Triton requires its pinned LLVM revision " + revision);
  return openLLVM(source, undefined, {kind: "triton", python: executable, version});
}

export async function openLLVM(
    source = fileURLToPath(new URL("../../../third_party/llvm-project", import.meta.url)),
    cache = process.env.COMPILER_AGENT_LLVM_CACHE ??
        fileURLToPath(new URL("../../../.deps/llvm", import.meta.url)),
    frontend?: Frontend) {
  const compiler = await discover(source, resolve(cache), frontend);
  const rust = frontend?.kind === "rustc" ? frontend : undefined;
  if (rust) {
    const library = rustLibrary(compiler.executable, rust);
    await access(library);

    const probe = await mkdtemp(join(tmpdir(), "tailor-rust-"));
    try {
      await command(
          [rustLoader, "--preload", library, rust.rustc, "-o", join(probe, "probe"), "-"],
          {input: "fn main() {}"});
    } finally {
      await rm(probe, {recursive: true, force: true});
    }
  }
  const [parameters, registry] = await Promise.all([
    optionCatalog(compiler),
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
  const passes = Object.fromEntries(Object.entries(supportedPasses).map(
      ([scope, names]) => [scope, names.filter(name => registered.has(name))]));
  if (registered.has("instcombine<no-verify-fixpoint>"))
    passes.function.push("instcombine<no-verify-fixpoint>");
  return llvmBackend(compiler, parameters, passes);
}
function llvmHelp(compiler: Toolchain, tool: string) {
  const frontend = compiler.frontend;
  if (frontend?.kind === "triton") return [tool, "--help-hidden"];
  if (frontend?.kind === "rustc")
    return [
      rustLoader, "--preload", rustLibrary(tool, frontend), frontend.rustc, "-Cllvm-args=--help-hidden",
      "--crate-type=lib", "--emit=obj", "-o", "/dev/null", "-"
    ];
  return [tool, "-x", "c", "-c", "/dev/null", "-o", "/dev/null", "-mllvm", "--help-hidden"];
}

async function optionCatalog(compiler: Toolchain) {
  const tool = compiler.executable;
  const help = async (scope: "llvm"|"driver"|"frontend"|"llc", args: string[]) => {
    const {out, err} = await command(args, {captureLimit: Infinity});
    return parseOptions(scope, out + err);
  };
  const llcHelp = [join(dirname(tool), "llc"), "--help-hidden"];
  if (compiler.frontend?.kind === "triton") {
    const [opt, llc] = await Promise.all([help("llvm", [tool, "--help-hidden"]), help("llc", llcHelp)]);
    const shared =
        Object.entries(opt).filter(([key, domain]) => llc["llc:" + key]?.syntax === domain.syntax);
    // The shared escape hatch forwards the same raw options to both stages.
    return {...Object.fromEntries(shared), "llvm:argv": opt["llvm:argv"], ...llc};
  }
  const catalogs = [help("llvm", llvmHelp(compiler, tool))];
  if (!compiler.frontend)
    catalogs.push(
        help("driver", [tool, "--help-hidden"]), help("frontend", [tool, "-cc1", "--help"]),
        help("llc", llcHelp));
  return Object.assign({}, ...await Promise.all(catalogs)) as Record<string, Domain>;
}

export function llvmBackend(
    compiler: Toolchain, parameters: Record<string, Domain> = {},
    passes = supportedPasses): CustomizationBackend {
  // The default check leaves a complete compiler even on hosts without incremental LLVM builds.
  const rust = compiler.frontend?.kind === "rustc" ? compiler.frontend : undefined;
  const tuningHeuristics = compiler.frontend?.kind === "triton" ? {
    inlining: heuristics.inlining,
    "ir-outlining-cost": heuristics["ir-outlining-cost"],
    "target-cost": [
      "llvm/include/llvm/CodeGen/BasicTTIImpl.h", "llvm/lib/Target/NVPTX/NVPTXTargetTransformInfo.cpp"
    ]
  } as Record<string, string[]>:
                                                                  heuristics;
  const prepared = new WeakMap<Setup, Map<string, string>>();
  return {
    name: compiler.frontend ? compiler.frontend.kind + "/LLVM" : "LLVM",
    analysis: llvmAnalysis,
    collectProfile,
    checkCorrectness: compiler.frontend?.kind === "triton" ? undefined : checkCorrectness,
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
      const clang =
          join(directory, "candidate/compile/llvm-build/bin", compiler.frontend ? "opt" : "clang");
      const probe = join(directory, "option-probe");
      await mkdir(probe);
      // Redirect complete hidden help to a file because the process transcript is bounded.
      const helpFile = join(directory, "options.log");
      await isolated(llvmHelp(compiler, clang), probe, probe, helpFile, signal);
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
      flags: rust ? ["-Copt-level=" + (objective === "code-size" ? "z" : "3")] :
                    [objective === "code-size" ? "-Oz" : "-O3"]
    }),
    parameters,
    passes,
    heuristics: tuningHeuristics,
    heuristicFunctions: Object.fromEntries(
        Object.entries(heuristicFunctions).filter(([name]) => Object.hasOwn(tuningHeuristics, name))),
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
      if ("heuristic" in scope && !Object.hasOwn(tuningHeuristics, scope.heuristic))
        throw new Error("Unknown heuristic");
      if ("functionTarget" in scope && rust)
        throw new Error("Rust file overrides target crate roots; this driver does not capture per-function pass traces");
      const patch = await scopedDiff(compiler, parent.patch, delta, (path, addOrDelete) => {
        if ("functionTarget" in scope)
          return !addOrDelete && path === "llvm/lib/Passes/PassBuilderPipelines.cpp";
        if ("heuristic" in scope)
          return !addOrDelete && tuningHeuristics[scope.heuristic].includes(path);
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
