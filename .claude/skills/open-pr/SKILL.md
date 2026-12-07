---
name: open-pr
description: Open a pull request for finished spec work, watch CI, act on the reviewer agent's comment, then hand the merge to a human. Use when the user asks you to open a PR or push a finished change for review.
---

# open-pr

Purpose: take finished, approved-spec work to an open pull request with green CI and a reviewed diff, then stop. A human merges.

## Read first

- `AGENTS.md` at the repo root, especially "Pull requests".
- `.github/pull_request_template.md`: the PR body follows it.
- The approved spec for the change.

## Steps

1. Check that the work has an approved spec, every acceptance criterion has a passing `AC-n:` test, and `pnpm check` exits 0. If not, stop.
2. Branch from an up-to-date `main`: `feat/<spec-slug>` or `fix/<topic>`. Commit with the attribution lines you were given, then `git push -u origin <branch>`. Never push to `main`.
3. Open the PR with `gh pr create`, using the body from `.github/pull_request_template.md`: spec path, AC → test table, commands run with results, migrations, risks. Keep a line `Spec: docs/specs/<name>.md` in the body; the reviewer workflow reads the path from it. Under Risks, list every setup step a human must do for the change to work: repository secrets, labels, settings or rulesets.
4. Wait for CI with `gh pr checks --watch`. The jobs are `check`, `e2e` and `integration`. Fix each failure, run `pnpm check`, push, and watch again. If CI is still red after 2 rounds of fixes, stop and ask a human. If a Claude step in CI fails without saying why, don't guess: ask the human for one diagnostic run with the action's `show_full_output: true` (the log is public), read it, and remove the flag before hand-off.
5. Read the reviewer agent's comment with `gh pr view --comments`. Fix blocking findings only, push, and let the reviewer run again. The same 2 rounds limit applies; after that, stop and ask a human.
6. Hand off: report the PR link, the CI status and any open findings. A human merges.

## Never

- Never merge, and never run `gh pr merge` with any flag.
- Never enable auto-merge.
- Never approve a review.
- Never push to `main` or force-push. The `guard-merge` hook in `.claude/hooks/guard-merge.ts` denies these; don't try to work around it.

## Stop and report if

- There is no approved spec, or an AC has no passing test.
- `pnpm check` fails and you can't fix it.
- CI or the reviewer still has blocking findings after 2 rounds.
- A hook denies a command. Report it; don't rephrase the command to get past it.

## Report

```markdown
## open-pr: <spec slug>

- PR: <link>
- CI: check <result>, e2e <result>, integration <result>
- Reviewer: <comment link, open blocking findings or "none">
- Stopped / reason: <reason or "None"> (a human merges)
```
