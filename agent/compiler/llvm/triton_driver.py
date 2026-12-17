"""Lower one pinned Triton CUDA specialization with the selected opt and llc."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import mkdtemp

import triton
from triton._C.libtriton import ir
from triton.backends.compiler import GPUTarget
from triton.backends.nvidia.compiler import get_features, get_ptx_version_from_options, sm_arch_from_capability


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("driver", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("--kernel", required=True)
    parser.add_argument("--signature", type=json.loads, required=True)
    parser.add_argument("--constants", type=json.loads, default={})
    parser.add_argument("--options", type=json.loads, default={})
    parser.add_argument("--arch", type=int, required=True)
    parser.add_argument("-o", "--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.suffix != ".cubin":
        parser.error("the output must use the .cubin suffix")
    cfg = json.loads(args.driver.read_text())
    if triton.__version__ != cfg["version"]:
        raise ValueError("Triton distribution version differs from the pinned frontend")
    source = args.source.resolve()
    if not source.is_relative_to(cfg["project"]):
        raise ValueError("Expected a kernel source within the project")
    sys.path[:0] = [str(source.parent), cfg["project"]]
    spec = importlib.util.spec_from_file_location(source.stem, source)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    kernel = getattr(module, args.kernel)
    unit = Path(mkdtemp(prefix="unit-", dir=cfg["analysis"]))
    backend, options, metadata, cpu, features = lower(kernel, args, unit)
    pipeline, name, llc_options = emit(cfg, source, args, unit, backend, options, metadata, cpu, features)
    explicit = cfg["filePipelines"].get(str(source), cfg.get("pipeline"))
    local = str(source) in cfg["fileFlags"] or str(source) in cfg["filePipelines"]
    info = dict(source=str(source), digest=hashlib.sha256(source.read_bytes()).hexdigest(),
                target="nvptx64-nvidia-cuda", cpu=cpu, features=[features], pipeline=pipeline, llcOptions=llc_options)
    (unit / "unit.json").write_text(json.dumps(info))
    with open(cfg["trace"], "a") as trace:
        invocation = dict(input=str(source), kernel=name, output=str(args.output.resolve()), llcOptions=llc_options)
        if explicit:
            invocation["pipeline"] = explicit
        if local:
            invocation["tunedFile"] = str(source)
        trace.write(json.dumps(invocation) + "\n")


def lower(kernel, args, unit):
    target = GPUTarget("cuda", args.arch, 32)
    backend = triton.compiler.make_backend(target)
    options = backend.parse_options(args.options)
    unknown = args.options.keys() - vars(options).keys()
    if unknown or "arch" in args.options:
        raise ValueError("Use --arch for the target and supply declared CUDA options: " + str(unknown))
    context = ir.context()
    ir.load_dialects(context)
    backend.load_dialects(context)
    signature = dict(args.signature, **dict.fromkeys(args.constants, "constexpr"))
    ast = triton.compiler.ASTSource(kernel, signature, args.constants)
    codegen = backend.get_codegen_implementation(options)
    mod = ast.make_ir(target, options, codegen, backend.get_module_map(), context)
    stages = {}
    backend.add_stages(stages, options, ast.language)
    metadata = dict(options.__dict__)
    for stage in ("ttir", "ttgir", "llir"):
        # Keep the pinned frontend and device-library linking, then hand its raw IR to our optimizer.
        if stage == "llir":
            os.environ["DISABLE_LLVM_OPT"] = "1"
        mod = stages[stage](mod, metadata)
        (unit / ("kernel." + stage)).write_text(str(mod))
    cpu = sm_arch_from_capability(args.arch)
    features = get_features(options, args.arch)
    return backend, options, metadata, cpu, features


def emit(cfg, source, args, unit, backend, options, metadata, cpu, features):
    device = ["-mtriple=nvptx64-nvidia-cuda", "-mcpu=" + cpu, "-mattr=" + features]
    flags = cfg["fileFlags"].get(str(source), cfg["flags"])
    if len(flags) % 2 or any(flag != "-mllvm" for flag in flags[::2]):
        raise ValueError("Expected LLVM arguments for the NVPTX backend")
    flags = flags[1::2]
    explicit = cfg["filePipelines"].get(str(source), cfg.get("pipeline"))
    pipeline = explicit or "default<" + cfg["defaults"][0][1:] + ">"
    opt = Path(cfg["opt"])
    bitcode = unit / "optimized.bc"
    optimize = [opt, *device, *flags, "-passes=" + pipeline,
                "-pass-remarks-output=" + str(unit / "middle.yaml"), unit / "kernel.llir", "-o", bitcode]
    if str(source) in cfg.get("traceFiles", []):
        with (unit / "passes.log").open("w") as trace:
            subprocess.run([*optimize, "-debug-pass-manager"], check=True, stderr=trace)
    else:
        subprocess.run(optimize, check=True)
    ptx = unit / "kernel.ptx"
    llc_flags = cfg.get("fileLlcFlags", {}).get(str(source), cfg.get("llcFlags", []))
    llc_options = [*device, *flags, "-O3", "-nvptx-short-ptr",
                   "-fp-contract=" + ("fast" if options.enable_fp_fusion else "off"), *llc_flags]
    subprocess.run([opt.with_name("llc"), *llc_options, "-pass-remarks-output=" + str(unit / "codegen.yaml"), bitcode, "-o", ptx], check=True)
    # Match the pinned CUDA backend's PTX ISA header and ptxas optimization policy.
    ptx_version = get_ptx_version_from_options(options, args.arch)
    assembly = re.sub(r"^\.version \d+\.\d+", f".version {ptx_version // 10}.{ptx_version % 10}",
                      ptx.read_text(), flags=re.MULTILINE)
    assembly = re.sub(r"^(\.target [^\n]+?),\s*debug\b", r"\1", assembly, flags=re.MULTILINE)
    ptx.write_text(assembly)
    names = re.findall(r"\.visible\s+\.entry\s+(\w+)", assembly)
    if len(names) != 1:
        raise ValueError("Expected one visible NVPTX kernel entry")
    metadata.update(name=names[0], target=dict(backend="cuda", arch=args.arch, warp_size=32))
    args.output.write_bytes(backend.make_cubin(assembly, metadata, options, args.arch))
    args.output.with_suffix(".json").write_text(json.dumps(metadata, default=str))
    return pipeline, names[0], llc_options


if __name__ == "__main__":
    main()
