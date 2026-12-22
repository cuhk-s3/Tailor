# Tailor

Project-specific compiler customization with the Pi TypeScript SDK. Register agent tools in `agent/tools/index.ts`. The session owns experimental state and acceptance decisions. Compiler-specific domains, source scopes and execution live in the backend. LLVM supplies the native C/C++ backend.

Run `npm run check` and `npm test` after changes to the session or compiler driver. The integration tests require Clang, opt, llvm-size and the platform build sandbox.

Keep compiler checkouts directly under `third_party/`. Pin benchmark projects as Git submodules under `third_party/bench/`, grouped by frontend in `cpp/` (C and C++), `rust/` or `triton/`.

## Documentation

Project documentation belongs under `docs/`, which contains Markdown files only. Do not add module-level README files. The root README is an entry point that links to the owning documents.

* **Organization.** Implemented features belong in `docs/implementations/`; proposals and design explorations belong in `docs/designs/`; change reviews belong in `docs/commits/`. Keep one Markdown document per feature or specific task; update it rather than splitting the same topic across multiple records.
* **Agent skills.** Keep optional tool guidance in `docs/implementations/skills/`. List each skill in the overview in `agent/prompt.ts`. The agent reads these files through `inspect`.
* **Names.** Use a plain topic name, such as `eval.md`. Do not add dates or `completed-`/`deprecated-` prefixes. Update links when renaming a document.
* **Contents.** Explain the feature's purpose, use and behavior. Put short examples in Markdown code blocks. Keep scripts, source files, standalone configurations and execution artifacts outside `docs/`.
* **Use.** Read the relevant documents before working and follow [docs/AGENTS.md](./docs/AGENTS.md). Private working history may remain under `.agents/notes/`; tracked documents must not link to it.

## Principles and Best Practices

Always follow good practices:

1. Use git frequently and meaningfully
2. Follow **Conventional Commits**
3. Keep `README.md`, documents, and this file up to date
4. Fix **all compiler warnings**
5. Keep a clean, layered project structure
6. Write high-quality comments that explain *why*, not *what*
7. Comments describe the current state, not the change history, unless it is a bugfix or a workaround for a critical known issue
8. Keep functions small, shallow, and focused on a single responsibility
9. Keep CHANGELOG concise (multiple related entries can be summarized in one line)
10. Follow [./docs/AGENTS.md](./docs/AGENTS.md) when writing documents, header comments, or anything else durable in prose

Always check whether a design/implementation is *elegant*:

(1) It retains a minimalist core and a clean conceptual model.
(2) It is simple enough that an experienced developer can understand it within five minutes without any explanation.

Always keep in mind the following principles to make it elegant before designing any new feature or changing existing behavior. Consider these principles, think twice, and then design:

1. KISS: Keep It Simple, Stupid. Is this the simplest design that works?
2. SINE: Simplicity Is Not Enough. Is this design analyzable, testable, and solver-friendly?
3. DRY: Don't Repeat Yourself. Are there existing abstractions/implementations that can be reused?
4. YAGNI: You Ain't Gonna Need It. Do we really need this feature now, or is it speculative?
5. SOLID: Single Responsibility, Open/Closed, Liskov Substitution, Interface Segregation, Dependency Inversion. Does this design adhere to these principles?

## Before Starting Work

1. Review recent history:

   ```bash
   git log [--oneline] [--stat] [--name-only] # Show brief/extended history
   git show [--summary] [--stat] [--name-only] <commit> # Show brief/extended history of a commit
   git diff <commit> <commit> # Compare two different commits
   git checkout <commit> # Checkout and inspect all the details of a commit
   ```
2. Understand existing design decisions before changing behavior
3. For large tasks, commit incrementally with clear messages

## Before Saving Changes

ALWAYS:

1. Clear all compiler warnings
2. Format code with `clang-format`
3. Ensure all tests pass (timeouts excepted)
4. Check changes with `git status`
5. Split work into small, reviewable commits
6. Ask the user to review your changes before committing
7. Use Conventional Commit messages:

```text
<type>[optional scope]: <title>

<body>

[optional footer]
```

* Title ≤ 50 characters
* Body explains intent and design impact

Cargo and Triton AOT projects explicitly select a frontend. See [Rust](docs/implementations/rust.md) and [Triton](docs/implementations/triton.md) for compiler setup and scope.
