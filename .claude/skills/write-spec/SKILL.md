---
name: write-spec
description: Write a new feature spec in docs/specs from the template and leave it as a draft for human review. Use when a feature needs a spec, when the user asks for one, or before building anything that has no approved spec.
---

# write-spec

Purpose: produce `docs/specs/<feature-slug>.md` with `status: draft`. A human approves it. You never implement it.

## Read first

- `AGENTS.md` at the repo root.
- `docs/specs/README.md`: workflow, how to write criteria, status values and the index.
- `docs/specs/_template.md`: the structure to copy.
- `job-notification-app-project-plan.md`: the plan row for this feature, plus any rule it relies on.

## Checklist

1. Look for an existing spec: list `docs/specs` and read the index in `docs/specs/README.md`. Check: no spec covers this feature. If one does, edit that spec instead of creating a second (keep its status unless a human says otherwise; a change to an approved spec needs a human).
2. Read the plan row for the feature and every spec it depends on. Check: you can name the dependencies and quote the plan row. If the plan does not support the feature, stop and ask.
3. Copy `docs/specs/_template.md` to `docs/specs/<feature-slug>.md` (kebab-case slug). Check: the file exists and the frontmatter says `status: draft`.
4. Fill in the problem and the scope. Every **Out** item says where it goes instead (another spec, a later tier, or "not planned"). Check: no Out item is bare.
5. Write the acceptance criteria as `AC-1`, `AC-2`, and so on, each Given / When / Then with a value someone can observe (a count, a stored field, an HTTP status, an email sent or not sent). Check: no vague words such as "fast" or "reliable" without a number.
6. Cover failure paths, not only the happy path. Check: at least one criterion per failure the plan row mentions.
7. Name the test file that proves each criterion. Check: every criterion names one. A criterion checked by a manual procedure says so and describes the procedure. If only a human can run it (outside the sandbox, on GitHub, in their own shell), give the exact commands so they can run them up front.
8. Number criteria once and never renumber. When you drop one, keep the number and write `~~AC-4~~ (removed: reason)`. Check: numbers are unique and ascending.
9. List every undecided product question under open questions, each with a default you would use. Check: no question lacks a default. Do not guess at product behaviour silently.
10. Add a row to the index table in `docs/specs/README.md` (spec link, phase, packages, status `draft`). If a "not written" row exists for this feature, replace it. Check: the row is present and the status matches the spec.
11. Run `pnpm format`, then `pnpm check`. Check: both exit 0.
12. Stop. Do not write tests or code for the spec. A human reviews it and sets `status: approved`.

## Stop and report if

- A spec already exists for this feature and the request would contradict it.
- The plan does not support the feature, or the plan row is missing. Ask before writing.
- Product behaviour is ambiguous in a way that changes scope and you cannot give a sensible default.
- `pnpm check` fails for a reason outside your files.

## Report

Reply in this format:

```markdown
## write-spec: <spec slug>

### Files changed

- <path>: <what changed>

### Commands run

- `<command>` → <result>

### Needs human review

- The spec (status: draft), the open questions and their defaults.

### Stopped / reason

- <stop reason> (or "None")
```
