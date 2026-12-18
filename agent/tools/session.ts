import {Type} from "typebox";
import type {Session} from "../session.ts";
import {argv, commands, text, tool} from "./definition.ts";

export function sessionTools(s: Session) {
  return [
    tool(
        "run_status", "Show measured candidates, remaining experiments, model budget and current best.",
        Type.Object({}), async () => s.status()),
    tool(
        "inspect",
        "List a directory or read a file. Area is project, compiler, or evidence (run artifacts including inputs). Offset counts bytes for files and entries for directories.",
        Type.Object({
          area:
              Type.Union([Type.Literal("project"), Type.Literal("evidence"), Type.Literal("compiler")]),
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
          stdin: Type.Optional(Type.Array(text, {
            minItems: 1,
            description:
                "For a deterministic CPU filter accepting arbitrary bytes, supply its argv starting with {build}/. Finish compares its exit status and binary stdout on identical stdin for 600 seconds."
          }))
        }),
        (p, signal) => s.establish(p, signal)),
    tool(
        "finish",
        "Rebuild and retest the selected configuration and publish the reproducible compiler bundle.",
        Type.Object({}), (_p, signal) => s.finish(signal), true),
  ];
}
