---
status: implemented
phase: Foundations
packages: [harness]
---

# Subagents

## Problem

One agent that plans, tests, builds and reviews its own work tends to approve its own mistakes. See the plan's AI-led development harness, "Subagents" row: planner, implementer, reviewer and test-writer defined in `.claude/agents`. The reviewer judges the diff without the author's reasoning, which catches more. These roles also set up the "Plan, then build" rung of the autonomy ladder for the MVP.

## Scope

**In:**

- Four Claude Code subagents in `.claude/agents/`: `planner`, `test-writer`, `implementer` and `reviewer`. Each has a narrow job, a tool list that fits it, and a fixed output format.
- A workflow section in `AGENTS.md`: which agent runs when, and what the main session passes to each one.
- A dev-only package `@job-alerts/harness` whose tests check the agent definitions in `pnpm check`. The Skills and Hooks steps will add their checks here.
- `.claude/settings.local.json` ignored by Git.

**Out (and where it goes instead):**

- Enforcing file boundaries with hooks (for example, blocking the implementer from editing tests): the "Hooks" step. Here, the boundaries are instructions plus the reviewer's check.
- Agents commenting on pull requests: the "Pull-request loop" step.
- Skills (`add-extractor`, `add-migration`, `write-spec`): the "Skills" step.
- Shared permission allowlists in `.claude/settings.json`: the "Guardrails" step.

## Behaviour

| Agent         | Job                                                                                | Tools                                                  | Edits                                                      | Model  |
| ------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------- | ------ |
| `planner`     | Turns an approved spec into a step-by-step plan: files, AC→test map, order, risks  | Read, Grep, Glob, Bash (read-only commands)            | Nothing                                                    | opus   |
| `test-writer` | Writes failing `AC-n:` tests and fixtures from the spec's acceptance criteria only | Read, Grep, Glob, Edit, Write, Bash                    | `*.test.ts`, `*.int.test.ts`, `e2e/`, `test-fixtures/`     | sonnet |
| `implementer` | Makes the failing tests pass, following the plan and package `AGENTS.md`           | Read, Grep, Glob, Edit, Write, Bash                    | Source files. Never tests, fixtures or acceptance criteria | sonnet |
| `reviewer`    | Reviews the diff against the spec and `AGENTS.md`, without the author's reasoning  | Read, Grep, Glob, Bash (read-only commands and checks) | Nothing                                                    | opus   |

**Workflow** (main session coordinates; no subagent starts another):

1. The spec is `approved`. → `planner` gets the spec path and returns a plan. In the MVP phase a human approves the plan.
2. `test-writer` gets the spec path and the plan. It returns the tests it wrote and shows that they fail for the expected reason.
3. `implementer` gets the spec path, the plan and the test files. It returns when `pnpm check` passes. If it believes a test is wrong, it stops and reports instead of changing the test.
4. `reviewer` gets **only** the spec path and the base ref (for example `main`). It reads the diff with `git diff <base>...HEAD` and judges it from scratch. The main session must not pass a summary, the plan or the author's reasoning.
5. Blocking findings go back to `implementer` (or `test-writer` for test gaps), then `reviewer` runs again on the new diff. After 2 review rounds with blocking findings left, stop and ask a human.

**Reviewer output:** a verdict (`approve` or `changes requested`), then findings ranked by severity (`blocking`, `should-fix`, `nit`). Each finding has a `file:line`, what is wrong and a concrete failure scenario. It also lists every acceptance criterion with the test that proves it, or `MISSING`.

## Acceptance criteria

Test file: `packages/harness/src/agents.test.ts` unless stated. AC-7 and AC-8 test agent behaviour, so they are checked by the procedure below; record the results in the PR.

- **AC-1:** Given `.claude/agents/`, when the harness test runs, then exactly the agents `planner`, `test-writer`, `implementer` and `reviewer` exist, each with `name` (matching the file name), `description`, `tools` and `model` in its frontmatter, and a non-empty body.
- **AC-2:** Given the `planner` and `reviewer` definitions, when the harness test runs, then neither lists `Edit`, `Write`, `NotebookEdit` or `Agent` in `tools`.
- **AC-3:** Given any agent definition, when the harness test runs, then its `tools` is an explicit list (no inherit-all) and no agent lists `Agent`, so subagents can't start other subagents.
- **AC-4:** Given the `reviewer` body, when the harness test runs, then it tells the reviewer to read the diff itself with `git diff`, to judge only from the diff, the spec and `AGENTS.md`, and to list every acceptance criterion with its proving test or `MISSING`.
- **AC-5:** Given the `implementer` body, when the harness test runs, then it forbids editing tests, fixtures and acceptance criteria, and says to stop and report if a test looks wrong.
- **AC-6:** Given every agent body, when the harness test runs, then each one points to `AGENTS.md` and names the output format it must return.
- **AC-7:** Given a throwaway branch with a planted bug that a test doesn't catch (for example, an off-by-one that sends a duplicate alert), when `reviewer` runs with only the spec path and base ref, then it reports the bug as `blocking` with its `file:line`.
- **AC-8:** Given an approved spec (`watch-check`), when `planner` runs on it, then it returns a plan that maps every acceptance criterion to a test file and edits no files (`git status` is unchanged).
- **AC-9:** Given the new package, when `pnpm check` runs, then it exits 0 and still finishes in under 60 seconds.

**Verification procedure:** for AC-7, create a throwaway branch with a small planted bug, run `reviewer`, record its verdict, then delete the branch. For AC-8, run `planner` on `docs/specs/watch-check.md` and compare `git status` before and after. For AC-1 to AC-3, also break one definition once (a missing field, `Edit` added to `reviewer`) to confirm the failure is reported, then revert it.

## Decisions

Resolved with the product owner on 2026-12-06.

1. **Models:** `opus` for `planner` and `reviewer`, `sonnet` for `test-writer` and `implementer`.
2. **Dry runs:** run AC-7 and AC-8 once in this change.
3. **`packages/harness`** holds checks on repo configuration (agents now, skills and hooks later).
4. **Review rounds:** after 2 rounds that still have blocking findings, stop and ask a human.

## Dependencies

- `test-pyramid`: the test-writer works within its tiers and fixture format.
- Specs workflow (`docs/specs/README.md`): agents only work from `approved` specs.
- Hooks step (later): enforces the file boundaries that this spec only states.
