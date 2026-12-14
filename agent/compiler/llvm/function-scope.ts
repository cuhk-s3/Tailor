import TreeSitter from "@vscode/tree-sitter-wasm";
import {fileURLToPath} from "node:url";

async function loadCpp() {
  await TreeSitter.Parser.init();
  return TreeSitter.Language.load(
      fileURLToPath(import.meta.resolve("@vscode/tree-sitter-wasm/wasm/tree-sitter-cpp.wasm")));
}
let cpp: ReturnType<typeof loadCpp>|undefined;

// Compare actual syntax on both sides. A patch can move line numbers or add nested blocks.
export async function checkFunctionEdit(before: string, after: string, name: string) {
  const language = await (cpp ??= loadCpp());
  const parser = new TreeSitter.Parser();
  parser.setLanguage(language);
  function surroundings(source: string) {
    const tree = parser.parse(source);
    if (!tree) throw new Error("Could not parse compiler source");
    try {
      const matches = tree.rootNode.descendantsOfType("function_definition").filter(fn => {
        const decl = fn?.childForFieldName("declarator");
        return decl?.childForFieldName("declarator")?.text === name;
      });
      const body = matches[0]?.childForFieldName("body");
      if (matches.length !== 1 || !body || body.type !== "compound_statement" || body.hasError ||
          body.firstChild?.type !== "{" || body.lastChild?.type !== "}")
        throw new Error("Expected one complete definition of " + name);
      // Macros and preprocessing directives inside braces can also affect later functions.
      const directives = body.descendantsOfType(
          ["preproc_def", "preproc_function_def", "preproc_include", "preproc_call"]);
      return [
        source.slice(0, body.startIndex + 1), source.slice(body.endIndex - 1),
        ...directives.map(node => node?.text)
      ];
    } finally {
      tree.delete();
    }
  }
  try {
    const original = surroundings(before), edited = surroundings(after);
    if (original.length !== edited.length || original.some((part, i) => part !== edited[i]))
      throw new Error("Outside selected heuristic function body: " + name);
  } finally {
    parser.delete();
  }
}
