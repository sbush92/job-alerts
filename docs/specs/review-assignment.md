---
status: approved
phase: Foundations
packages: [harness]
---

# Review assignment

## Problem

Pull requests get a review comment from the CI reviewer agent, but no human is asked to review them, so a PR waits until someone notices it. The repository has three maintainers: `sbush92`, `hutchibw` and `waifupillowz`. The plan's harness table describes a human merging every PR after review (the "Pull-request loop" row in `job-notification-app-project-plan.md`). Reviewers should be asked automatically, and the PR template should tell them what to check.

## Scope

**In:**

- `.github/CODEOWNERS`: the three maintainers own every path, so GitHub requests their review on every PR. GitHub never requests the PR's author.
- A reviewer checklist at the end of `.github/pull_request_template.md`. The existing sections stay, including the `Spec:` line that `pr-review.yml` reads.
- `AGENTS.md` Pull requests: say who is asked to review.

**Out (and where it goes instead):**

- Requiring a code owner's approval to merge: not planned (Decision 2). Reviews are requested, not required.
- Owners by path: not planned while there are three maintainers.
- Issue templates: not planned.

## Behaviour

- `.github/CODEOWNERS` has one rule, `* @sbush92 @hutchibw @waifupillowz`, and a comment that says reviews are requested, not required.
- The PR template ends with a `## Reviewer checklist` section before the footer, with these unticked boxes:
  - commits are signed (GitHub shows Verified);
  - no secrets, `.env` files or credentials in the diff;
  - a human read any migration SQL before adding `migration-reviewed`;
  - docs (`AGENTS.md`, specs) are updated with the behaviour.

## Acceptance criteria

Test file: `packages/harness/src/review-assignment.test.ts`.

- **AC-1:** Given `.github/CODEOWNERS`, then its only rule (ignoring comments and blank lines) is `*` owned by exactly `@sbush92`, `@hutchibw` and `@waifupillowz`.
- **AC-2:** Given `.github/pull_request_template.md`, then it has a `## Reviewer checklist` section after `## Risks`, with at least four `- [ ]` items that mention signed commits, secrets, the `migration-reviewed` label and docs. The `Spec:` line and the sections that pr-loop AC-1 checks are still present.
- **AC-3:** Given `AGENTS.md` Pull requests, then it names `.github/CODEOWNERS` and says reviews are requested from the maintainers, not required.
- **AC-4:** `pnpm check` passes.
- **AC-5 (live procedure):** after merge, the human checks that GitHub validates the file. Run `gh api repos/sbush92/job-alerts/codeowners/errors --jq '.errors | length'` and expect `0`. On the next agent PR, `hutchibw` and `waifupillowz` should appear as requested reviewers.

## Decisions

Resolved with the product owner on 2026-12-07.

1. **All three maintainers own everything.** Whoever didn't open the PR is asked to review. On agent PRs, opened as `sbush92`, that means `hutchibw` and `waifupillowz`.
2. **Reviews are requested, not required.** The ruleset does not turn on "Require review from Code Owners". The merge flow stays the same when the other maintainers are busy.
3. **The template keeps its sections and gains a reviewer checklist.** `open-pr` and the CI reviewer depend on the current sections.

## Dependencies

- `pr-loop`: the PR template (its AC-1 must still pass) and the `AGENTS.md` Pull requests section.
- `guardrails`: the checklist repeats the signed-commit, secrets and migration-label rules for human reviewers.
