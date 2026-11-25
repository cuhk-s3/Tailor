# AGENTS.md: the documentation standard

How to write the prose that stays: designs under `docs/designs/`, implementation and validation records under `docs/implementations/`, reviews under `docs/commits/`, header comments and commit messages. [AGENTS.md](../AGENTS.md) owns the engineering and directory rules; this file owns the writing.

Keep one Markdown file per feature or specific task, named after its topic. Write a normal feature explanation rather than a dated agent journal. Include short examples directly as code blocks; `docs/` contains no scripts, source files or standalone configuration files.

## Writing rules

Write for a compiler engineer, a person or an agent, who has not read the code. Prefer plain English to metaphor. For the specification, it needs to be precise and complete.

Public contracts describe the current state, not the change history. Avoid "previously", "now" and "no longer", and avoid citing commits, branches or review threads in contracts; name the live mechanism instead. Design and implementation records may cite decision dates, commits and validation evidence.

State the contract: what holds, under which conditions, and what happens when they do not.

One rule per paragraph. Emphasis marks the clause that changes behaviour and nothing else. Numbers carry their provenance, so "about 70% of seeds solve over the full type lattice" is a claim and "yields are good" is not.

Keep the prose concise. Avoid appending text everywhere. Avoid adding clauses everywhere.

## Use natural writing

Use [natural writing](https://github.com/flutter/flutter/blob/fdf8a01bd014798113aa59ac5b4fd3c30573d9eb/.agents/agents/reidbaker-agent/skills/natural-writing/SKILL.md). For example, avoid:

- Puffery ("a testament to", "a pivotal moment").
- Dangling commentary ("highlighting", "reflecting", "showcasing").
- Promotional verbs ("boasts", "features", "leverages", "ensures").
- Copula inflation ("serves as" where "is" is meant).
- Negative parallelism ("not only X but also Y").
- Three adjectives chosen for rhythm.
- False ranges, where "from X to Y" spans nothing.
- Elegant variation: repeat the name instead of finding a synonym.
- Weasel attribution ("it is generally accepted").
- A closing paragraph that speculates about future work; end on the last fact.
- Overused punctuation (curly/smart quotes and en- and em-dashes).

## Formatting

One physical line per paragraph. Use editor soft-wrap. Code blocks, tables, and list structure keep their formatting; code comments stay under the linter's column limit.

Sentence case headers. Plain `*` bullets, no emoji (unless in the top-level README.md). Straight quotes and apostrophes. Em dashes sparingly, since two on a page is already many; commas and parentheses do the same work.

A bold title and a colon, `**Title**:`, may open a list item or a paragraph that needs a small title. Tables only where the data is tabular: two facts are a sentence.

## The slop checklist

Hunt these in any document you touch. Four are mechanical, so grep first: the temporal words ("now", "currently", "previously", "no longer", "used to"), a distinctive phrase from any rule you stated, `**` runs beyond a term's first mention or a small title, and a number with no measurement behind it.

* The same rule stated in two homes. Keep one, link the other.
* Narrated history in durable prose: "previously", "was renamed", a commit or branch cited as if it were a fact about the code.
* A war story told inline where one sentence of rule and a link to an implementation note would do.
* Status annotations in prose or diagrams: "implemented", "planned", "future work". Status rots; the repo layout and the spec's roadmap carry it.
* A hand-maintained inventory of rules, tests, options, or files that the tree already carries. Name where it lives instead.
* Reasoning transcripts: derivations, alternatives weighed, proof of the obvious branch, a walkthrough of a test. Keep the contract, move the rationale to a design note.
* The same rationale repeated beside each of several sibling functions. State it once, at the thing they share.
* Paragraph walls: one paragraph carrying several rules and a parenthetical aside. Split it, or demote the detail to the document that owns it.
* Emphasis inflation. Bold, CAPS and "critically" everywhere mean nothing stands out.
* A table built for two rows, or a bulleted list of one.
* Numbers with no provenance, and percentages whose denominator is not stated.

Two failures survive every grep, so read the diff for them: a paragraph that grew a second subject, and a passage explaining how you got there rather than what holds.

## Quality and length

For documentation, comments, and other prose, prioritize rewriting existing text over appending new text. Integrate changes into the relevant passage and remove repetition, outdated explanations, and unnecessary detail.

Treat length as part of quality. Keep text simple, easy to follow and short enough that users will read it, yet precise: no document under `docs/` is a detailed reference.
