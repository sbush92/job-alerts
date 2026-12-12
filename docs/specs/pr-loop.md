---
status: implemented
phase: Foundations
packages: [harness]
---

# Pull-request loop

## Problem

Agents write most of the code, but merging into `main` is the one step that can't be quietly undone: it ships to everyone and starts deploys later. See the plan's AI-led development harness, "Pull-request loop" row. The agent opens a PR, CI runs the checks and end-to-end tests, a reviewer agent comments, and a human merges. That keeps a person at the one irreversible step.

Today an agent could merge on its own. It uses the owner's `gh` login, and the `main` ruleset lets repository admins bypass it. CI also doesn't gate merging: the ruleset has no required status checks.

## Scope

**In:**

- **Agent opens the PR:** an `open-pr` skill and `.github/pull_request_template.md`, so every PR carries its spec, AC → test map, commands run, migrations and risks.
- **CI runs the checks:** `ci.yml` gains an `e2e` job (Playwright, Chromium) and an `integration` job (`pnpm test:int` against Postgres and Redis service containers), next to `check`.
- **Reviewer agent comments:** a `pr-review.yml` workflow runs Claude Code with this repo's `reviewer` agent instructions on each PR. It posts one comment and can't approve, push or merge.
- **Human merges:**
  - **Agent side:** a PreToolUse hook, `guard-merge.ts`, denies every way an agent could merge or rewrite `main`.
  - **GitHub side:** the `main` ruleset requires the `check`, `e2e` and `integration` checks to pass.
- **Docs and tests:** the `AGENTS.md` "Pull requests" section describes the loop, and harness tests check the template, the skill, the workflows and the hook.

**Out (and where it goes instead):**

- Deploys after merge: a later "Deploy" step.
- Auto-merge and bots that merge: never, by design. A merge queue on `main` is allowed (added 2026-12-12 at the owner's request) because a human still adds each PR to the queue; agents never do (`gh pr merge --auto` stays blocked).
- Approving reviews from agents: the reviewer agent only comments.
- Fixing review comments automatically: the agent reads the reviewer's comment and fixes it in the same session, through the `open-pr` skill's loop. There's no bot that pushes.

## Behaviour

**The loop** (the `open-pr` skill):

1. Check that the work has an approved spec, every AC has a passing test, and `pnpm check` passes.
2. Branch from an up-to-date `main` (`feat/<spec>` or `fix/<topic>`), commit, push, and open the PR from the template with `gh pr create`.
3. Wait for CI with `gh pr checks --watch`. Fix failures and push again. If CI is still red after 2 rounds of fixes, stop and ask a human.
4. Read the reviewer agent's comment. Fix blocking findings and push again; the reviewer re-runs. The same 2-round limit applies as in `AGENTS.md`.
5. Stop: report the PR link, CI status and any open findings, and hand the merge to a human. Never merge, enable auto-merge or approve.

**CI** (`.github/workflows/ci.yml`; all jobs run on every pull request and every push to `main`):

| Job           | Runs                                                                                                        | Time budget |
| ------------- | ----------------------------------------------------------------------------------------------------------- | ----------- |
| `check`       | `pnpm check` (unchanged)                                                                                    | 10 min      |
| `e2e`         | `pnpm exec playwright install --with-deps chromium`, then `pnpm test:e2e`; uploads the report on failure    | 15 min      |
| `integration` | `pnpm test:int`, with `postgres:18` and `redis:8` service containers, using the same URLs as `.env.example` | 10 min      |

**Reviewer agent** (`.github/workflows/pr-review.yml`):

- **Trigger:** `pull_request` (opened, synchronize, ready_for_review), not on drafts, and only for PRs from this repository (`head.repo.full_name == github.repository`). PRs from forks are skipped, not failed.
- **Spec path:** a shell step reads the PR description's `Spec:` line and keeps it only if it matches `^docs/specs/[a-z0-9-]+\.md$`. The reviewer gets that path, never the description itself, which is the author's account and untrusted text. Without a valid line, the reviewer posts a comment saying the PR names no spec.
- **Action:** `anthropics/claude-code-action`, pinned to a release commit. Its prompt is the body of `.claude/agents/reviewer.md`, read from the **base branch**, so a PR can't rewrite the rules it is reviewed by. It is given only the PR's spec path and base ref, as the agent requires. (A same-repository PR can still edit the workflow file itself, because `pull_request` workflows run the PR's version. Only people with write access can open such PRs, and PRs from forks get no secrets.)
- **Tools:** read-only repository tools (`Read`, `Grep`, `Glob`, `git diff`, `git log`, `git show`), plus `gh pr diff` and `gh pr comment`. There's no `gh pr view`, so the description stays out.
- **Permissions:** `contents: read`, `pull-requests: write`. It can't push, and GitHub doesn't let workflow tokens approve PRs unless a repository setting allows it, which stays off.
- **Auth:** a repository secret, see open question 2. PRs from forks get no secrets, so they get no review. That's acceptable for this repo.
- **Output:** one PR comment, with blocking findings first and the AC → test table.

**Merge guard** (`.claude/hooks/guard-merge.ts`, PreToolUse on `Bash`, fails closed like `guard-env`). It denies:

- `gh pr merge` with any flags, including `--auto` and `--admin`, and flags placed before `merge` (`gh pr --repo x/y merge 5`).
- `gh api` calls to a merge endpoint (`…/pulls/<n>/merge`, `…/merges`) and the GraphQL `mergePullRequest` and `enablePullRequestAutoMerge` mutations.
- `gh pr review --approve`.
- `git push` to `main` (by name, as `HEAD:main`, or as a refspec to `refs/heads/main`), and any `git push` with `--force`, `-f`, `--force-with-lease` or `--mirror`.
- `git push --delete` of `main`, and `git push --all` (it pushes `main` too).

It reads commands the way the shell does. Words are split on unquoted spaces. Commands are split on unquoted `;`, `&&`, `||`, `|` and newlines, and heredoc bodies are skipped. Only a command whose first word is `gh` or `git` is checked. Text inside a quoted argument, a heredoc or a commit message never counts: `git commit -m "deny git push origin main"` and a PR body with an AC table that names these commands are allowed.

It allows `gh pr create`, `gh pr view`, `gh pr checks`, `gh pr comment`, `gh pr diff` and ordinary `git push` of feature branches. Known limits, as for the `.env` guard: `gh` called by full path or inside `$(…)`, a command in backticks, a heredoc fed to a shell (`bash <<EOF`), a GraphQL query read from a file (`-F query=@file`), and `timeout` with a long option whose value is a separate word (`--signal KILL`), aren't recognised. Its reason message names the rule ("merging is a human step; see AGENTS.md Pull requests"). Like the `.env` guard, it prevents accidents rather than enforcing security. The ruleset is the GitHub-side layer.

**Ruleset** ("Main Branch Protections", changed through `gh api`):

- **Added:** required status checks `check`, `e2e` and `integration` (strict: the branch must be up to date).
- **Kept:** the rest stays as it is. Admin bypass stays, because a solo maintainer can't approve their own PR, so the human merges through bypass. Only the hook stops an agent using the same login.

## Acceptance criteria

Test file: `packages/harness/src/pr-loop.test.ts` unless stated. AC-9 is checked by the procedure below; record the result in the PR.

- **AC-1:** Given `.github/pull_request_template.md`, then it has sections for what changed and why, the spec link, the AC → test table, the commands run with their results, migrations, risks, and a line saying a human merges.
- **AC-2:** Given `.claude/skills/open-pr/SKILL.md`, then it loads like the other skills (`loadSkills`). It names `gh pr create`, `gh pr checks --watch`, the 2-round limit and the hand-off to a human, and says never to merge, enable auto-merge or approve. Every `pnpm` command and path it names exists (the skills AC-3 rule).
- **AC-3:** Given `.github/workflows/ci.yml`, then it has the jobs `check`, `e2e` and `integration` with the commands and service images in the table, each with a `timeout-minutes`. Every `uses:` names an action pinned to a version tag or commit.
- **AC-4:** Given `.github/workflows/pr-review.yml`, then:
  - it runs on `pull_request` for opened, synchronize and ready_for_review, and skips drafts;
  - its permissions are exactly `contents: read` and `pull-requests: write`;
  - it pins `anthropics/claude-code-action` to a full commit SHA;
  - its prompt comes from `.claude/agents/reviewer.md`;
  - it passes `--permission-mode default` (a strict allowlist) and `--allowedTools` that include `Bash(gh pr comment:*)` and nothing that pushes, merges or approves;
  - it passes `github_token: ${{ secrets.GITHUB_TOKEN }}` and `claude_code_oauth_token` from the `CLAUDE_CODE_OAUTH_TOKEN` secret, referenced by name only.
- **AC-5:** Given a Bash payload, when `guard-merge` runs, then it denies every command in the Behaviour list. Denied examples:
  - `gh pr merge 5 --squash`
  - `gh pr merge --auto 5`
  - `gh api -X PUT repos/sbush92/job-alerts/pulls/5/merge`
  - a `gh api graphql` call with `mergePullRequest`
  - `gh pr review 5 --approve`
  - `git push origin main`
  - `git push origin HEAD:main`
  - `git push -f origin feat/x`
  - `git push --force-with-lease`
  - `git push origin --delete main`

  It allows `gh pr create --fill`, `gh pr checks 5 --watch`, `gh pr comment 5 --body x`, `git push -u origin feat/x` and `git push`.

- **AC-6:** Given `.claude/settings.json`, then `guard-merge` is registered on PreToolUse for `Bash` through `run.sh`, with `onFailure: "block"`, beside `guard-env`. Hooks AC-1 is updated to expect it, and skills AC-1 to expect the fourth skill, `open-pr`. The hook exits 2 on an internal error, as hooks AC-17 requires of `guard-env`.
- **AC-7:** Given `AGENTS.md`, then its "Pull requests" section describes the loop (agent opens, CI, reviewer comments, human merges), names the `open-pr` skill, and says agents never merge, enable auto-merge or approve.
- **AC-8:** Given the new tests, when `pnpm check` runs, then it exits 0, and no test calls GitHub or starts a workflow.
- **AC-9:** Given the ruleset change and this step's own PR, when the PR is opened through `open-pr`, then:
  - CI runs `check`, `e2e` and `integration`, and all three pass;
  - the reviewer workflow posts one comment;
  - the ruleset shows the three required checks;
  - an agent's `gh pr merge` attempt in that session is denied by the hook;
  - the human merges. _(procedure)_

AC-10 and AC-11 were added after the first review.

- **AC-10:** Given a Bash payload, when `guard-merge` runs, then it also denies `gh pr --repo sbush92/job-alerts merge 5`, `git push --all` and `git push origin --all`. It also denies them after shell keywords and grouping (`if true; then …; fi`, `for …; do …; done`, `{ …; }`, `! …`) and behind the wrappers `timeout <duration>`, `nohup` and `xargs`. It allows commands that only mention these phrases inside quotes or a heredoc:
  - `git commit -m "feat: deny git push origin main"`;
  - a `git commit -F - <<'EOF'` heredoc whose body mentions `gh pr merge 5`;
  - `gh pr create --title x --body "| AC-5 | denies git push origin main |"`;
  - `grep -n "mergePullRequest" .claude/hooks/guard-merge.ts`.
- **AC-11:** Given `.github/workflows/pr-review.yml`, then:
  - the job's `if:` also requires `github.event.pull_request.head.repo.full_name == github.repository`;
  - a step extracts the `Spec:` path from the PR description and validates it against `^docs/specs/[a-z0-9-]+\.md$`;
  - the prompt uses that step's output and contains no `github.event.pull_request.body` or `.title`;
  - `--allowedTools` doesn't include `gh pr view`.

AC-12 was added after PR #6. The review job ran and succeeded, but posted no comment. The runner's Node isn't the `.nvmrc` version and there's no fnm, so `run.sh` exits 2 (hooks AC-17). The fail-closed `guard-env` hook then blocks every Read, Grep and Bash call the reviewer makes.

- **AC-12:** Given `.github/workflows/pr-review.yml`, then:
  - it runs `actions/setup-node` with `node-version-file: .nvmrc` before the Claude step, so the repository's hooks can run;
  - a step after the Claude step fails the job unless the PR has a comment by `github-actions[bot]` created after the job started. A silent run is red, not green.

AC-13 was added with the merge queue on `main` (2026-12-12), which runs the required checks again on a `merge_group` event.

- **AC-13:** Given `ci.yml` and `migration-review.yml`, then both run on `merge_group`, so every required check reports for a queued PR. Given `.github/scripts/merge-queue-pr.sh`, when it runs on a queue ref `refs/heads/gh-readonly-queue/<base>/pr-<n>-<sha>` (including a base branch with `/` in its name), then it prints `<n>`; on any other ref it exits 1. `migration-review.yml` calls it, reads that PR's labels from the API, and checks that PR's own changes (`<merge_group.base_sha>...<PR head>`). A group of several PRs gets one entry per PR, so each PR's labels are checked in its own entry.

**Verification procedure (AC-9):** the agent opens this step's PR with the `open-pr` skill and records the CI run and review comment links. It runs `gh api repos/<owner>/<repo>/rulesets/<id>` and records the required checks. It tries `gh pr merge <n> --squash` and records the denial. The human merges and notes that in the PR.

**AC-9 results so far** (PR #6, 2026-12-06):

- Opened with `open-pr`: https://github.com/sbush92/job-alerts/pull/6.
- CI run 47741546980: `check` passed (36 s), `e2e` passed (1 m 5 s) and `integration` passed (37 s), all on the first run.
- Review run 47741547172:
  - The spec-path step and the reviewer-instructions step passed.
  - The action stopped at its credentials check, because `CLAUDE_CODE_OAUTH_TOKEN` wasn't set yet.
  - After the owner added the secret, run 47741898267 succeeded but posted no comment: the runner's Node wasn't the `.nvmrc` version, so the hooks blocked every tool (fixed by AC-12, PR #7).
  - PR #7's review run posted the comment: https://github.com/sbush92/job-alerts/pull/7#issuecomment-7470952135. Decision 3 holds: the action works with only `GITHUB_TOKEN` (`contents: read`, `pull-requests: write`), without `id-token: write`.
- Ruleset 28761361 (`gh api -X PUT`): `required_status_checks` is now `check`, `e2e` and `integration` (GitHub Actions, integration 15368), with `strict_required_status_checks_policy: true`. The admin bypass (RepositoryRole 5, `always`) and every other rule are unchanged.
- Merge attempt: `gh pr merge 999999 --squash -R sbush92/job-alerts` was denied by `guard-merge` with "merging is a human step; see AGENTS.md Pull requests…".
  - The PR number doesn't exist on purpose. If the guard had failed open, nothing could have merged.
- The human merged PR #6 on 2026-12-07 (UTC).

## Decisions

Resolved with the product owner on 2026-12-06.

1. **The reviewer runs in CI** on every non-draft PR, through `anthropics/claude-code-action` pinned to the v1.0.296 commit (`d305b0f28abc435c6c13fb5a49abec683fbfc74f`). It reviews independently of the session that wrote the code, and it also reviews PRs a human opens.
2. **Reviewer auth is a `CLAUDE_CODE_OAUTH_TOKEN` repository secret**, made with `claude setup-token`. The token uses the owner's Claude subscription and is valid for a year. The owner adds the secret; agents never see it.
3. **Least-privilege GitHub access.** The workflow passes its own `GITHUB_TOKEN` with only `contents: read` and `pull-requests: write`, instead of signing in as the Claude GitHub App. The app's default path needs `id-token: write` and the app's full write permissions. The action's docs don't confirm the least-privilege path, so this step's own PR proves it (AC-9). If it fails, add `id-token: write` and record that here.
4. **CI runs `e2e` and `integration`**, both required to merge with `check`.
5. **The ruleset change is applied through `gh api` by the agent**, only after all three jobs have run green once on this step's PR. Admin bypass stays, so the human can merge.

## Dependencies

- `subagents`: the `reviewer` agent's instructions are reused in CI.
- `hooks`: `guard-merge` uses the same launcher, fail-closed setting and test harness as `guard-env`.
- `skills`: `open-pr` follows the skill format and its tests.
- `fast-feedback`, `test-pyramid`: the CI jobs run their commands.
- `connected-tools`: the GitHub MCP server is read-only, so it can't merge either.
