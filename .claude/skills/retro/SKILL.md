---
name: retro
description: Run the weekly retro on how agent-led work went, find the root cause of every task that needed a human fix, and write the lessons into the rules, skills and tests. Use when the Monday retro issue is open, the user asks for a retro, or at the end of a week of spec work.
---

# retro

Purpose: turn the week's human fixes into written rules, so the harness improves as the project grows. The retro proposes; a human approves the PR.

## Read first

- `AGENTS.md` at the repo root, especially "Learning loop".
- `docs/specs/learning-loop.md`: what counts as "needed a human fix".
- `docs/retros/README.md`: the lessons log, so you don't repeat an old lesson.
- The Monday "Retro: week of <date>" issue, if one is open.

## Steps

1. Run `pnpm retro:collect --since <YYYY-MM-DD>` for the week (the default is the last 7 days). Check: you have the summary table with flagged PRs first.
2. Ask the human which tasks they fixed or steered by hand: a hook lockout, a rejected plan, a correction in chat. Nothing else records these. Wait for the answer.
3. For each flagged PR and each item from step 2, find the root cause: read the review comment, the CI log and the human commits' diff. Name the missing rule, skill step or test, not just the symptom.
4. Write `docs/retros/<YYYY>-W<ww>.md` from `docs/retros/_template.md`: data, what needed a human, root causes, changes, carried over.
5. Make the small changes in the same branch: an `AGENTS.md` line, a skill step, a gotcha in a package `AGENTS.md`. Anything that changes behaviour or needs a new test gets a spec through the `write-spec` skill, as a draft for the human.
6. Add each lesson to the lessons log in `docs/retros/README.md`: date, lesson, where it was encoded, link.
7. Open the PR with the `open-pr` skill. A human merges.

## Never in a retro

- Never edit a test to make it pass.
- Never weaken a guardrail (sandbox, permission rules, hooks) unless the human explicitly agrees in the session.
- Never edit an approved spec's acceptance criteria. Those changes go through the normal spec process.

## Stop and report if

- `gh` isn't logged in, so `pnpm retro:collect` fails.
- A lesson can only be encoded by weakening a guardrail and the human hasn't agreed.

## Report

- The retro file path, the lessons added to the log, the specs drafted, and the PR link.
