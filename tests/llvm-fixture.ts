// The fixture builds a compiler launcher from a pinned Git tree. Its frontend jobs use the host Clang.
import {mkdtemp, mkdir, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openLLVM} from "../agent/compiler/llvm/backend.ts";
import {command} from "../agent/compiler/llvm/process.ts";

export async function compilerFixture() {
  const root = await mkdtemp(join(tmpdir(), "compiler-source-"));
  const source = join(root, "source"), cache = join(root, "cache");
  await mkdir(join(source, "llvm/lib/Analysis"), {recursive: true});
  const host = (await command(["which", "clang"])).out.trim();
  await writeFile(join(source, "llvm/lib/Analysis/InlineCost.cpp"), `
#include <unistd.h>
#include <stdio.h>
#include <string.h>
#include <vector>
int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "--version") == 0) { puts("fixture clang baseline"); return 0; }
  argv[0] = (char *)"${host}";
  std::vector<char *> args(argv, argv + argc);
  args.push_back((char *)"-DFIXTURE_POLICY=0");
  args.push_back(nullptr);
  execv(argv[0], args.data());
  return 1;
}
`);
  await writeFile(join(source, "llvm/Untouched.cpp"), "int untouched() { return 42; }\n");
  await writeFile(join(source, "llvm", "CMakeLists.txt"), `
cmake_minimum_required(VERSION 3.20)
project(CompilerFixture CXX)
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY "\${CMAKE_BINARY_DIR}/bin")
file(MAKE_DIRECTORY "\${CMAKE_RUNTIME_OUTPUT_DIRECTORY}")
add_executable(clang lib/Analysis/InlineCost.cpp Untouched.cpp)
add_custom_target(clang-resource-headers)
foreach(tool opt llc llvm-size llvm-nm llvm-objdump)
  find_program(host_\${tool} \${tool} REQUIRED)
  add_custom_target(\${tool} COMMAND "\${CMAKE_COMMAND}" -E create_symlink
                    "\${host_\${tool}}" "\${CMAKE_RUNTIME_OUTPUT_DIRECTORY}/\${tool}")
endforeach()
`);
  await command(["git", "init", "-q", source]);
  await command(["git", "-C", source, "add", "."]);
  await command([
    "git", "-C", source, "-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-qm",
    "Compiler fixture"
  ]);
  return {root, source, cache, backend: await openLLVM(source, cache)};
}
