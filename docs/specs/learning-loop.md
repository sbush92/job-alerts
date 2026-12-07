---
status: implemented
phase: Foundations
packages: [retro, harness]
---

# Learning loop

## Problem

The harness only gets better if someone notices where agents went wrong and writes the fix into the rules, skills or tests. Today those lessons live in chat sessions and get lost. The plan's AI-led development harness, "Learning loop" row: "Weekly retro: which tasks needed human fixes, then update AGENTS.md, skills and tests", so that "the harness improves as the project grows".

This project already has lessons that only exist in session history:

- the hooks lockout when Node wasn't on the hook PATH;
- the CI reviewer that ran with blocked tools and said nothing;
- `git commit -a` breaking the stop-check tests;
- tests that leaked GitHub Actions' event variables;
- git commands that fail halfway inside the sandbox.

## Scope

**In:**

- **`retro` package** (`packages/retro`, dev-only): `pnpm retro:collect --since <date>` reads the week's merged PRs and their commits, reviewer comments and CI runs through `gh`, and prints a markdown summary. The logic is pure functions over `gh`'s JSON, tested offline with fixtures.
- **`retro` skill** (`.claude/skills/retro/SKILL.md`): the weekly procedure. Collect the data, ask the human what they fixed by hand, find the root cause of each flagged task, write the retro, make the small fixes, and open a PR.
- **Retro records:** `docs/retros/_template.md`, one `docs/retros/<YYYY>-W<ww>.md` per week, and `docs/retros/README.md` with a lessons log. Each lesson names where it was written down (an `AGENTS.md` line, a skill step, a test or a spec).
- **Weekly trigger:** `.github/workflows/retro.yml` (Decision 1).
- **`AGENTS.md`:** a "Learning loop" section, the `retro` skill in the Skills list, and `retro:collect` in Commands.
- **First retro:** run on everything since the harness work began, to capture the lessons above (AC-9).

**Out (and where it goes instead):**

- Automatic edits to rules or tests without a human. The retro proposes; a human approves the PR.
- Session transcripts and hook-denial logs as data. They're local, private and unstructured. The human brings what they remember to the retro instead (skill step 2).
- Dashboards and long-term metrics. Revisit once there are several months of retros.

## Behaviour

**What counts as "needed a human fix"** (per merged PR in the week):

| Signal         | How it's detected                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Human commits  | Non-merge commits on the PR without the `Co-Authored-By: Claude` trailer. Merge commits ("Update branch") don't count. |
| Review rounds  | `github-actions[bot]` comments starting `## Review:`. A round with verdict "changes requested" is blocking.            |
| CI failures    | Failed runs of the `CI` and `PR review` workflows on the PR's head branch.                                             |
| Fix follow-ups | Merged PRs titled `fix…` in the same week.                                                                             |
| Limit hits     | 2 or more blocking review rounds, or 2 or more CI failures: the round limit was reached.                               |

A PR with any signal is **flagged**. The summary lists every PR with its counts, then the flagged ones first.

**`pnpm retro:collect --since YYYY-MM-DD [--until YYYY-MM-DD]`** (default: the 7 days before today, today excluded, so weekly windows never overlap):

- calls `gh pr list --state merged --search "merged:<since>..<until>" --json …`, `gh pr view <n> --json commits,comments` and `gh run list --branch <head> --json …`;
- needs `gh` to be logged in; it only reads.
- prints markdown: a totals line, then a table (PR, title, agent commits, human commits, review rounds (blocking), CI failures, flags).

**The `retro` skill**, run once a week:

1. Run `pnpm retro:collect` for the week.
2. Ask the human which tasks they fixed or steered by hand. Nothing else records these: a hook lockout, a rejected plan, a correction in chat.
3. For each flagged PR and each item from step 2, find the root cause: read the review comment, the CI log, the human commits' diff. Name the missing rule, skill step or test, not just the symptom.
4. Write `docs/retros/<YYYY>-W<ww>.md` from the template: data, what needed a human, root causes, changes, carried over.
5. Make the small changes in the same branch: an `AGENTS.md` line, a skill step, a gotcha in a package `AGENTS.md`. Anything that changes behaviour or needs a new test gets a spec through `write-spec`, as a draft for the human.
6. Add each lesson to the lessons log in `docs/retros/README.md`: date, lesson, where it was encoded, link.
7. Open the PR with `open-pr`. A human merges.

Never in a retro: edit a test to make it pass, weaken a guardrail (sandbox, permission rules, hooks) without the human explicitly agreeing in the session, or edit an approved spec's acceptance criteria. Those go through the normal spec process.

## Acceptance criteria

Test file: `packages/retro/src/collect.test.ts` unless noted. All offline.

- **AC-1:** Given a fixture PR with two Claude-trailer commits, one commit without the trailer and one merge commit, then the summary counts 2 agent commits and 1 human commit, and flags the PR.
- **AC-2:** Given bot comments with verdicts "approve", "changes requested" and "changes requested", plus a comment from a human, then the PR has 3 review rounds, 2 of them blocking, and the limit-hit flag.
- **AC-3:** Given CI runs on the head branch with conclusions failure, failure and success, from the workflows `CI` and `PR review`, then the PR has 2 CI failures and the limit-hit flag. Runs of other workflows (CodeQL) don't count.
- **AC-4:** Given a week with one clean PR and one flagged PR, then the markdown has the totals line and both rows, with the flagged PR first. A merged PR titled `fix…` is flagged as a fix follow-up.
- **AC-5:** Given the CLI with `--since 2026-12-01 --until 2026-12-07` and a fake `gh` runner, then it calls `gh pr list` with `merged:2026-12-01..2026-12-07` and no write command. Invalid dates exit 2 with a message. No network in the test.
- **AC-6:** Given `.claude/skills/retro/SKILL.md`, then it loads with the other skills, names `pnpm retro:collect`, `docs/retros/_template.md`, `write-spec` and `open-pr`, and has the "Never in a retro" rules. Test file: `packages/harness/src/learning-loop.test.ts`, and skills AC-1 expects five skills.
- **AC-7:** Given `docs/retros/_template.md` and `docs/retros/README.md`, then the template has the five sections and the README has a lessons log table (date, lesson, encoded in, link). Test file: `packages/harness/src/learning-loop.test.ts`.
- **AC-8:** Given `AGENTS.md`, then it has a "Learning loop" section naming the skill, the weekly cadence and the human approval, plus `pnpm retro:collect` in Commands. Test file: `packages/harness/src/learning-loop.test.ts`.
- **AC-9 (live procedure):** the agent runs the `retro` skill once for everything since 2026-11-30 and opens its PR. Its lessons log records at least the five lessons in the Problem section, each encoded somewhere (or carried over with a reason). The human merges it.
- **AC-10:** `pnpm check` passes.
- **AC-11:** Given `.github/workflows/retro.yml`, then:
  - it runs on `schedule` (a weekly cron on Monday) and `workflow_dispatch`;
  - its permissions are exactly `contents: read`, `issues: write`, `pull-requests: read` and `actions: read` (the last two added after the first review: `retro:collect` reads PRs and workflow runs);
  - it sets up Node from `.nvmrc`, installs with `pnpm install --frozen-lockfile` and runs `pnpm retro:collect`;
  - it opens the issue with `gh issue create`, using `--body-file`, not interpolated text;
  - every `uses:` is pinned.

  Test file: `packages/harness/src/learning-loop.test.ts`.

## Decisions

Resolved with the product owner on 2026-12-07.

1. **A Monday GitHub issue starts the retro.** A scheduled workflow, `.github/workflows/retro.yml`, runs every Monday. It runs `pnpm retro:collect` for the previous 7 days and opens an issue titled "Retro: week of <date>" with the summary. Its permissions are `contents: read`, `issues: write`, `pull-requests: read` and `actions: read`. No model runs. The human then runs `/retro` in a session, reading the issue.
2. **Small fixes go in the retro's own PR.** One PR per week: the retro write-up plus its small text fixes. Behaviour changes and new tests get their own spec.
3. **The first retro covers everything since 2026-11-30**, the start of the harness work (AC-9).

## Dependencies

- `skills`: the new `retro` skill; skills AC-1 expects five skills.
- `pr-loop`: retros are opened with `open-pr`, and the reviewer's `## Review:` comments are a data source.
- `guardrails`: `gh` reads from inside the sandbox (`api.github.com` is allowed). A scheduled workflow is a new workflow file, so editing it asks the human.
