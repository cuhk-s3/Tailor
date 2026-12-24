import {Type} from "typebox";
import type {Session} from "../session.ts";
import {argv, commands, text, tool} from "./definition.ts";

export function sessionTools(s: Session) {
  return [
    tool(
        "run_status",
        "Show measured candidates, remaining experiments, model budget current best and recent evidence IDs. Use analysis_overview for the full catalog.",
        Type.Object({}), async () => s.status()),
    tool(
        "inspect",
        "List a directory or read a file. Areas include project, compiler, evidence (run artifacts including inputs) and skills (optional method guides). Offset counts bytes for files and entries for directories.",
        Type.Object({
          area: Type.Union([
            Type.Literal("project"), Type.Literal("evidence"), Type.Literal("compiler"),
            Type.Literal("skills")
          ]),
          path: Type.String(),
          offset: Type.Optional(Type.Integer({minimum: 0}))
        }),
        p => s.inspect(p.area, p.path, p.offset)),
    tool(
        "baseline",
        "Freeze a build and correctness recipe. Commands are argv arrays executed in the project. Use {compiler} for the selected frontend, {cxx} for C++, {cargo} for pinned Cargo and {project} for the source directory. Build into {build}; the compiler wrapper supplies optimization flags. In tests/workloads {build} is the built project directory. Supply artifact for size or benchmark argv for performance.",
        Type.Object({
          build: commands,
          tests: commands,
          artifact: Type.Optional(text),
          benchmark: Type.Optional(argv),
          application: Type.Optional(Type.Array(text, {
            minItems: 1,
            description:
                "Deterministic CPU filter for independent evaluation. Give the executable relative to the build directory, without {build}/, followed by fixed arguments. It must read arbitrary bytes on stdin and write its result to stdout."
          }))
        }),
        (p, signal) => s.establish(p, signal)),
    tool(
        "finish",
        "Publish the best measured compiler bundle. Performance uses the winning search measurement directly.",
        Type.Object({}), (_p, signal) => s.finish(signal), true),
  ];
}
