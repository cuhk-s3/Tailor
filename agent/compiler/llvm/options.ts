// Help spellings retain the distinction between joined, separate and fixed arguments.
import type {Domain, ParameterValue} from "../customization.ts";

type Scope = "driver"|"frontend"|"llvm"|"llc";

export function parseOptions(scope: Scope, help: string): Record<string, Domain> {
  const catalog: Record<string, Domain> = Object.create(null);
  const llvmStyle = scope === "llvm" || scope === "llc";
  let current: Domain|undefined;
  for (const line of help.split("\n")) {
    if (!(llvmStyle ? /^  +-{1,2}\w/ : /^  -\S/).test(line)) {
      if (current && /^    +\S/.test(line)) {
        current.help = (current.help + " " + line.trim().replace(/\s+/g, " ")).trim();
        const choice = /^\s+=([^\s]+)\s+-/.exec(line)?.[1];
        if (llvmStyle && choice && current.kind === "value") (current.choices ??= []).push(choice);
      } else
        current = undefined;
      continue;
    }
    const body = line.trimStart();
    // The Clang table printer separates operands with one space, and may also use one
    // space before the description of a long spelling. Metavariables can contain spaces.
    const syntax = llvmStyle ?
        body.split(/\s+-(?:\s|$)/, 1)[0].trimEnd() :
        body.match(/^-(?:<[^>]*>|[^\s<])+(?: (?=<|\[<)(?:<[^>]*>|[^\s<])+)*/)?.[0] ?? body;
    const first = syntax.split(/\s/, 1)[0];
    const key = first.replace(/^-+/, "").split(/[=[<]/, 1)[0];
    const name = scope === "llvm" ? key : scope + ":" + (llvmStyle ? key : syntax);
    const kind = syntax.includes("<") ? "value" : "switch";
    current = {scope, syntax, kind, help: body.slice(syntax.length).trim().replace(/^- /, "")};
    const previous = catalog[name];
    if (previous && previous.syntax !== syntax) {
      // Some LLVM options advertise both a bare switch and a value-taking form.
      if (current.kind === "switch") {
        catalog[scope + ":" + syntax] = current;
        continue;
      }
      catalog[scope + ":" + previous.syntax] = previous;
    }
    catalog[name] = current;
  }
  // Exact argv covers unadvertised spellings, response files, repeated options and compound forms.
  catalog[scope + ":argv"] =
      {scope, syntax: "", kind: "argv", help: "Exact argument vector in this scope; use [] to omit."};
  return catalog;
}

export function parameterArgs(domain: Domain, value: ParameterValue): string[] {
  let args: string[];
  if (domain.kind === "argv") {
    if (!Array.isArray(value)) throw new Error("Expected an argument vector");
    args = value;
  } else if (domain.scope === "llc" && /^-\S+ </.test(domain.syntax)) {
    args = [domain.syntax.split(" ", 1)[0], String(value)];
  } else if (domain.scope === "llvm" || domain.scope === "llc") {
    const flag = domain.syntax.split(/[=[<]/, 1)[0];
    args = value === true && (domain.kind === "switch" || domain.syntax.includes("[=")) ?
        [flag] :
        [flag + "=" + value];
  } else if (domain.kind === "switch") {
    args = value ? [domain.syntax] : [];
  } else {
    const values = Array.isArray(value) ? value : [String(value)];
    let index = 0;
    const words = domain.syntax.match(/(?:<[^>]*>|[^\s<])+/g) ?? [];
    args = words.map(word => {
      const slot = word.search(/\[?</);
      if (slot < 0) return word;
      if (index >= values.length) throw new Error("Missing operand for " + domain.syntax);
      return word.slice(0, slot) + values[index++];
    });
    if (index !== values.length) throw new Error("Wrong operand count for " + domain.syntax);
  }
  if (domain.scope === "driver" || domain.scope === "llc") return args;
  const forward = domain.scope === "frontend" ? "-Xclang" : "-mllvm";
  return args.flatMap(arg => [forward, arg]);
}
