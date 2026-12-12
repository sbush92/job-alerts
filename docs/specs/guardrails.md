---
status: implemented
phase: Foundations
packages: [harness, db]
---

# Guardrails

## Problem

An agent run can go wrong: it can loop, wander outside the repo, reach a host it shouldn't, read a secret, or ship a schema change nobody read. The plan's AI-led development harness, "Guardrails" row, asks for "Sandboxed environment, permission allowlist, no production credentials, an iteration cap per task, human review of every database migration" to limit the cost of a bad run.

Most of the earlier steps already prevent accidents in text (the `.env` and merge guards). This step adds limits that the operating system, Claude Code's permission system and GitHub enforce. The hooks spec hands two items to this step: enforce `.env` access below the text level, and narrow `guard-env`'s false positives (hooks Decision 5, Known limits).

## Scope

**In:**

- **Sandbox:** Claude Code's Bash sandbox, turned on in `.claude/settings.json`, failing closed, with a short list of commands that must run outside it.
- **Permission rules:** `allow` for the routine read and check commands, `ask` for edits to the guardrails themselves and to migrations, `deny` for `.env` files and a few dangerous commands. Bypass mode is switched off.
- **No production credentials:** credential environment variables are hidden from sandboxed commands, a harness test checks that the repo holds no credentials and only local service URLs, and GitHub's secret scanning and push protection stay on.
- **Iteration caps:** `maxTurns` on every subagent, `--max-turns` on the CI reviewer, and one place in `AGENTS.md` that lists every limit.
- **Migration review:** a required CI check, `migration-review`, that fails while a PR changes migrations without the `migration-reviewed` label. Only a human adds the label; `guard-merge` denies it to agents. The same check fails if an existing migration file is edited or deleted.
- **`guard-env` narrowing:** a dot-leading glob word is denied only if it can match a `.env` file name, so `jq '.jobs[0]'` and `--template '{{.number}}'` work again.

**Out (and where it goes instead):**

- `network.strictAllowlist` (refuse unlisted hosts without asking). Claude Code honours it only in user or managed settings, not in the repo. `AGENTS.md` documents it as an optional personal setting.
- A dev container or VM. The sandbox is lighter and covers the Bash commands an agent runs. Revisit if the project gains collaborators.
- A spending cap for interactive sessions. Claude Code has `--max-budget-usd` and `--max-turns` only in print mode. The subagent and CI caps here, plus the existing round limits, bound a run instead.
- Making the CI reviewer post its comment (PR #6 ran without commenting). That's a pr-loop fix, see open question 4.
- Sentry and production deploys: Observability and Deploy rows.

## Behaviour

**Sandbox** (`.claude/settings.json`, `sandbox`):

- `enabled: true`, `failIfUnavailable: true` (no silent fallback to unsandboxed), `allowUnsandboxedCommands: false` (the model can't opt a command out).
- On Linux and WSL2 it needs `bubblewrap` and `socat`: `sudo apt-get install bubblewrap socat`. The CI reviewer runs with the sandbox off instead (Decision 7): GitHub's runners can't start it.
- Sandboxed commands can write only inside the repo and the temp directory, plus `~/.local/state/fnm_multishells` (fnm's per-shell links). Reads of `.env` files are denied by the `Read` deny rules below, which the sandbox also enforces; `.env.example` stays readable.
- Network: `allowedDomains` is `registry.npmjs.org`, `github.com`, `api.github.com`, `codeload.github.com` and `*.githubusercontent.com`. Any other host prompts the human.
- `credentials.envVars` denies `GITHUB_MCP_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` to sandboxed commands. MCP servers and hooks run outside the sandbox, so the GitHub MCP server still gets its token.
- `excludedCommands`, which run outside the sandbox but still go through permissions and hooks: `docker` and `sg docker` (the sandbox blocks the Docker socket), `git push`, `git fetch` and `git pull` (the remote uses SSH, which doesn't go through the sandbox's HTTP proxy), `pnpm install` (writes the global pnpm store), and the commands that need local Postgres, Redis or a browser: `pnpm test:int`, `pnpm test:e2e`, `pnpm db:migrate`, `pnpm db:readonly-role`, `pnpm dev`.

**Permission rules** (`.claude/settings.json`, `permissions`):

- `allow`: `pnpm check`, `lint`, `format`, `typecheck`, `test`, `pnpm exec vitest run …`, `git status`, `git diff`, `git log`, `git show`, `gh pr view`, `gh pr checks`, `gh pr diff`, `gh run view`, `gh run list`.
- `ask`: edits to `.claude/settings.json`, `.claude/hooks/**`, `.claude/agents/**`, `.github/workflows/**` and `packages/db/migrations/**`. Changing a guardrail or a migration by hand always needs a person.
- `deny`: `Read` and `Edit` of `.env` files (every `.env` and `.env.*` name except `.env.example`, at any depth), `gh pr merge` and any `drizzle-kit push`.
- `disableBypassPermissionsMode: "disable"`.

**No production credentials:**

- There is no production yet. When there is, its credentials live only in the deploy platform's secret store: never in the repo, a `.env` file or an agent's shell.
- A harness test reads every tracked file (`git ls-files`) and fails on credential shapes: GitHub tokens (`github_pat_`, `ghp_`, `gho_`, `ghs_`), Anthropic keys (`sk-ant-`), AWS access keys (`AKIA` + 16), private-key blocks, and a Postgres or Redis URL with a password whose host isn't local. It also checks that workflows reference only the secrets `GITHUB_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN`, and that `.env.example`, `.mcp.json`, `docker-compose.yml` and `ci.yml` use only local hosts (`localhost`, `127.0.0.1`, `postgres`, `redis`).
- GitHub secret scanning and push protection are already on for the repository; this step records that and keeps them on.
- `assertLocalDatabaseUrl` already guards `db:migrate` and `db:readonly-role`.

**Iteration caps:**

| Limit             | Where                               | Value                                                   |
| ----------------- | ----------------------------------- | ------------------------------------------------------- |
| Subagent turns    | `maxTurns` in `.claude/agents/*.md` | planner 40, test-writer 60, implementer 80, reviewer 50 |
| CI reviewer turns | `--max-turns` in `pr-review.yml`    | 30                                                      |
| Review rounds     | `AGENTS.md` Subagents               | 2, then ask a human (exists)                            |
| CI fix rounds     | `open-pr` skill                     | 2, then ask a human (exists)                            |
| Stop check        | `stop-check.ts`                     | blocks once (exists)                                    |
| CI job time       | `timeout-minutes`                   | 10 to 15 (exists)                                       |

When a subagent hits `maxTurns`, Claude Code returns its output marked partial. The main session treats that like a stop: it reports and asks before resuming. `AGENTS.md` gains a "Limits" section with this table.

**Migration review:**

- New workflow `.github/workflows/migration-review.yml`, job `migration-review`, on `pull_request` (opened, synchronize, reopened, labeled, unlabeled), permissions `contents: read` and `pull-requests: write` (only to remove the label, see AC-13).
- It also runs on `merge_group` (`checks_requested`), because `main` uses a merge queue (added 2026-12-12, see `pr-loop.md`). That event has no PR or labels, so a step reads the PR number from the queue branch (`gh-readonly-queue/<base>/pr-<n>-<sha>`), the PR's labels from the API, and its head from `refs/pull/<n>/head`. The script then checks that PR's own changes (`<merge_group.base_sha>...<PR head>`) with those labels. Labels are read once per queue run.
- It lists files changed under `packages/db/migrations/` against the base. If none, it passes. If any, it passes only when the PR has the label `migration-reviewed`, and otherwise fails with "Every migration needs human review: read the SQL, then add the migration-reviewed label".
- It also fails if a `.sql` file or snapshot that exists on the base is modified, renamed or deleted (`_journal.json` may gain entries).
- `guard-merge` also denies adding that label: `gh pr edit … --add-label` naming `migration-reviewed` (in any form), `gh label` commands naming it, and `gh api` calls that post it to `…/labels`. Removing it is allowed.
- The `add-migration` skill and the PR template say a human adds the label after reading the SQL.
- After its first green run, `migration-review` joins the ruleset's required checks, as in pr-loop Decision 5. The label is created once with `gh label create`.

**`guard-env` narrowing:** today any Bash word that starts with `.` and contains `*?[{` is denied (hooks AC-15), which blocks `jq` and Go-template syntax. Instead, such a word is denied only if, read as a glob with braces expanded, it can match a `.env` file name: `.env`, `.env.local`, `.env.production`, `.env.development.local`, or `.env.<suffix>`, where `<suffix>` is the word's own text after its last dot (so `.e*.staging` is tested against `.env.staging`). Every name the hooks tests deny stays denied. The OS-level sandbox and `Read` deny rules now back up what the text check misses.

**Implementation notes** (found while building):

- **Deny patterns:** permission globs have no "except", so "every `.env.*` name except `.env.example`" is written with negated character classes (`**/.env.[!e]*`, `**/.env.e[!x]*`, `**/.env.ex[!a]*`, `**/.env.example?*`). Partial names such as `.env.exa` slip through these patterns; `guard-env` still denies them at the text level.
- **`.env.example` stays readable:** the sandbox turns `Read` deny rules into read denials, and these patterns also catch `.env.example`. `sandbox.filesystem.allowRead` re-allows it.
- **Placeholder files:** the sandbox mounts `/dev/null` over protected paths that don't exist in the repo (`.bashrc`, `.vscode`, `.claude/commands` and so on). Git lists them as untracked, and Prettier fails reading them. `.gitignore` lists them, which also keeps Prettier off them.
- **fnm inside the sandbox:** `fnm env` writes its per-shell link under `$XDG_RUNTIME_DIR` (`/run/user/<uid>`), which is read-only in the sandbox. Unset `XDG_RUNTIME_DIR` first, so fnm uses the allowed `~/.local/state/fnm_multishells`. Hooks run outside the sandbox and aren't affected.
- **Excluded commands must stand alone:** a call is excluded only if every part of it matches an entry. `docker compose ps | head` runs sandboxed, and so does anything with `$(…)`, `cd` or a redirect.
- **`guard-merge`** also denies `--label migration-reviewed` and `-l migration-reviewed` on any `gh` command, such as `gh pr create`, not only `gh pr edit`.

## Acceptance criteria

Test file: `packages/harness/src/guardrails.test.ts` unless noted. All of them run offline.

- **AC-1:** Given `.claude/settings.json`, then `sandbox` has `enabled: true`, `failIfUnavailable: true`, `allowUnsandboxedCommands: false`, the `allowedDomains` above, the `credentials.envVars` denials above, and `excludedCommands` covering exactly the commands listed in Behaviour.
- **AC-2:** Given `.claude/settings.json`, then the `deny` rules match `.env`, `.env.local`, `apps/api/.env`, `.env.production` and `.env.development.local` for both `Read` and `Edit`, and match nothing for `.env.example` (checked with a glob matcher). They also deny `gh pr merge` and `drizzle-kit push`.
- **AC-3:** Given `.claude/settings.json`, then the `allow` and `ask` lists are as in Behaviour, no `allow` rule matches a `deny` example, and `disableBypassPermissionsMode` is `"disable"`. The existing hooks registration is unchanged (hooks AC-1, pr-loop AC-6 still pass).
- **AC-4:** Given every file in `git ls-files`, then none contains a credential shape from Behaviour (the test builds its patterns at run time, so it doesn't match itself). Given the workflows, then the only secrets referenced are `GITHUB_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN`. Given `.env.example`, `.mcp.json`, `docker-compose.yml` and `ci.yml`, then every service URL's host is local.
- **AC-5:** Given each `.claude/agents/*.md`, then its frontmatter has `maxTurns` with the value in the table. Given `pr-review.yml`, then `claude_args` has `--max-turns 30`. Given `AGENTS.md`, then a "Limits" section lists every row of the table.
- **AC-6:** Given `.github/workflows/migration-review.yml`, then it runs on the five `pull_request` types, has exactly `contents: read` and `pull-requests: write`, checks for the `migration-reviewed` label, and fails on a modified, renamed or deleted base migration.
- **AC-7:** The migration-review script is a file (`.github/scripts/migration-review.sh`) that the workflow calls. Given a temp git repo with a base commit holding one migration, when the script runs on a head that: adds no migration → exit 0; adds a migration without the label → exit 1 with the message; adds one with the label → exit 0; edits the base `.sql` file → exit 1 even with the label; only appends to `_journal.json` with the label → exit 0.
- **AC-8:** Given a Bash payload, when `guard-merge` runs, then it denies `gh pr edit 7 --add-label migration-reviewed`, `gh pr edit 7 --add-label=bug,migration-reviewed`, `gh label create migration-reviewed`, and `gh api -X POST repos/o/r/issues/7/labels -f 'labels[]=migration-reviewed'`. It allows `gh pr edit 7 --remove-label migration-reviewed` and `gh pr edit 7 --add-label bug`.
- **AC-9:** Given a Bash payload, when `guard-env` runs, then it allows `jq '.jobs[0].steps[]' f.json`, `gh run view 1 --json jobs --jq '.jobs[]'` and `gh pr list --template '{{.number}}'`. Every command the hooks tests deny is still denied, including `cat .e*`, `cat .[e]nv` and `cat {.env,x}`. Test file: `packages/harness/src/hooks.test.ts` (hooks AC-15 is reworded to match).
- **AC-10:** Given `pr-review.yml`, then the Claude step's `claude_args` pass `--settings '{"sandbox":{"enabled":false}}'` (no `settings:` input) and has no `show_full_output: true`, while `.claude/settings.json` keeps the sandbox on (Decision 7; this criterion first required installing `bubblewrap` and `socat` in CI). Given `.claude/skills/add-migration/SKILL.md` and the PR template, then both say a human adds `migration-reviewed`, and the skill still passes the skills tests.
- **AC-11:** `pnpm check` passes.
- **AC-12 (live procedure):** after the human installs `bubblewrap` and `socat`, in a new session, the agent records that:
  - `pnpm check` passes inside the sandbox;
  - `touch ~/guardrails-probe` fails, and `curl -sI https://example.com` is blocked or prompts;
  - `printenv GITHUB_MCP_TOKEN` prints nothing in a sandboxed command;
  - `docker compose ps` and a feature-branch `git push` work;
  - on this step's PR, `migration-review` passes (no migrations), then is added to the ruleset's required checks;
  - an agent `gh pr edit --add-label migration-reviewed` is denied;
  - this PR's `review` job posts its comment with the sandbox on in CI. If `bwrap` can't start on the runner (Ubuntu 24.04 restricts unprivileged user namespaces through AppArmor), add `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` to the install step and record it here.

**AC-12 results so far** (2026-12-07):

- In the agent session that built this step:
  - `pnpm check` passed inside the sandbox (279 tests);
  - `touch ~/guardrails-probe` failed with "Read-only file system";
  - `.env.example` was readable;
  - `docker compose ps` ran outside the sandbox through `sg docker` (this machine's Docker needs the `docker` group).
- In a fresh interactive session, in auto mode, the owner's Claude ran:
  - `curl -sI https://example.com`: blocked with `403 … blocked-by-allowlist`. In auto mode an unlisted host is refused rather than prompted, which meets "blocked or prompts".
  - `GITHUB_MCP_TOKEN`: not set inside the sandbox. Checked with a byte count, not by printing the value.
  - `pnpm test:int`: ran outside the sandbox and passed (4 files, 20 tests).
- On PR #8:
  - `migration-review` passed (no migrations) and was added to ruleset 28761361's required checks, next to `check`, `e2e` and `integration`. Strict mode and admin bypass are unchanged.
  - An agent's `gh pr edit 999999 --add-label migration-reviewed` was denied by `guard-merge`. The PR number doesn't exist on purpose. The deny message still talks only about merging; a clearer message is a follow-up. (Resolved by AC-15.)
- **Closed since** (2026-12-08):
  - The CI reviewer can't run with the sandbox on: GitHub's runners block it (see "CI sandbox" below and Decision 7). It runs with the sandbox off, and has posted its review on every PR since #9.
  - The owner created the `migration-reviewed` label (`gh label list -S migration-reviewed` lists it).
  - Feature-branch `git push` has worked from the sandbox on every PR since #8.
- **Was pending:**
  - The CI reviewer running with the sandbox on. `claude-code-action` loads `.claude/` from the base branch, so PR #8's own review ran with `main`'s settings, which had no sandbox. The first PR after the merge shows whether `bwrap` starts on the runner.
  - The owner creates the `migration-reviewed` label. Agents can't, by design.

**Fix after merge:** the script tests inherited GitHub Actions' `GITHUB_EVENT_NAME` and `GITHUB_EVENT_PATH`. On a `synchronize` run, the script then read the real PR event. Its `before` commit doesn't exist in the temp repos, so three tests failed in CI (PR #8's last push). The tests now clear `GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH` and `GITHUB_OUTPUT` and set them only where a case needs them. A local run with a fake `synchronize` payload in the environment reproduced the failure before the fix and passes after it.

**CI sandbox:** with the sandbox on (PR #9's first run), the CI reviewer finished in 4 turns with no permission denials and posted nothing. Ubuntu 24.04 runners block the unprivileged user namespaces `bwrap` needs (AppArmor), so every sandboxed Bash command failed. Allowing them with `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` made a plain `bwrap` smoke test pass. But the reviewer still posted nothing. One run with `show_full_output` showed every Bash call failing with `apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied`. The reviewer reported that it couldn't review. The sandbox's seccomp step needs a nested user namespace that GitHub's runners don't allow. Decision 7 records what we did instead.

AC-13 was added after the first review.

- **AC-13:** Given the migration-review script on a `pull_request` `synchronize` event (`GITHUB_EVENT_NAME`, and `GITHUB_EVENT_PATH` pointing at a payload with `before` and `after`), when the push itself changes files under `packages/db/migrations/`, then it exits 1 even with the label, saying "New migration changes since the last review: a human must re-check the SQL and re-apply the migration-reviewed label". It also writes `void_label=true` to `$GITHUB_OUTPUT` (when set). A workflow step that runs only when that output is true then **removes the `migration-reviewed` label** from the PR with the workflow's `GITHUB_TOKEN` (`gh api -X DELETE …/issues/<n>/labels/migration-reviewed`). After that every run just checks whether the label is present: another label, `reopened` or a later push can't make an old approval count again, and only a human can put the label back (`guard-merge` denies it to agents). Label changes made with `GITHUB_TOKEN` don't start new workflow runs, so the failed run stays red until the human re-adds the label. (Amended after the second review, Decision 5.) The tests also tighten AC-1: each `credentials.envVars` entry is `{ name, mode: "deny" }`. AC-4's URL scan covers tests and docs too, allowing only the made-up hosts they use.
- **AC-14 (after the first retro; approved by the product owner on 2026-12-07; the `new` aliases were added after review round 1):** Given a Bash payload, when `guard-merge` runs, then it allows these read-only commands that name the label:
  - `gh pr list -l migration-reviewed`, `gh pr list --label migration-reviewed`, `gh issue list -l migration-reviewed` and `gh search prs --label migration-reviewed`;
  - `gh label list -S migration-reviewed` and `gh label view migration-reviewed`;
  - `gh api repos/o/r/labels/migration-reviewed` and `gh api repos/o/r/issues/7/labels` with no write method and no field flags.

  It still denies every AC-8 command, plus:
  - `gh pr create -l migration-reviewed`, `gh issue create --label migration-reviewed`, their aliases `gh pr new -l migration-reviewed` and `gh issue new --label migration-reviewed`, and `gh issue edit 7 --add-label migration-reviewed`;
  - `gh label edit bug --name migration-reviewed` and `gh label clone o/other` (clone copies labels, including this one);
  - `gh api repos/o/r/issues/7/labels --input labels.json`, which carries no label text.

  Test file: `packages/harness/src/guardrails.test.ts`.

- **AC-15 (after the first retro; approved by the product owner on 2026-12-07):** Given a denied label command, then the deny reason says that adding `migration-reviewed` is a human step after reading the SQL, and names `AGENTS.md` Guardrails. Denied merge, approve and push commands (`gh pr merge 7`, `gh pr review 7 --approve`, `git push origin main`, `git push --force`) keep the existing reason. Test file: `packages/harness/src/guardrails.test.ts`.
- **AC-16 (requested by the product owner on 2026-12-07, after PR #14):** Given a Bash payload, when `guard-merge` runs, then it denies with the label reason:
  - `gh api repos/o/r/issues/7/labels -F 'labels[]=@l.txt'` and `gh api repos/o/r/issues/7/labels --field=labels[]=@l.txt`. A `-F`/`--field` value that reads from a file (`=@`) can carry the label without naming it, so it is denied like `--input`.
  - `gh api -X DELETE -X POST repos/o/r/issues/7/labels -f 'labels[]=migration-reviewed'`. gh uses the last `-X`/`--method`, and so does the hook. A word that is the value of another flag is not a method, for gh or the hook: `… -f 'labels[]=migration-reviewed' -q --method=DELETE`, `… -t -XDELETE` and `… -f --method=DELETE` are still label writes (the last two added after review round 1).

  It still allows `gh api -X POST -X DELETE repos/o/r/issues/7/labels/migration-reviewed` (the last method is DELETE: a removal), and `gh api repos/o/r/labels -F per_page=100 -X GET` (a read: GET is the last method, no file value). Test file: `packages/harness/src/guardrails.test.ts`.

## Decisions

Resolved with the product owner on 2026-12-06.

1. **The sandbox fails closed** (`failIfUnavailable: true`). Sessions in this repo don't start without `bubblewrap` and `socat`.
2. **A human approves each migration with the `migration-reviewed` label**, enforced by the required `migration-review` check. `guard-merge` stops agents adding the label.
3. **Edits to guardrail files and migrations ask a person** (`ask` rules on settings, hooks, agents, workflows and migrations).
4. **The CI reviewer fix shipped first** as PR #7 (pr-loop AC-12). This spec adds only the sandbox packages and `--max-turns` to `pr-review.yml`, and tightens the AC-12 test (the start-time filter), as PR #7's review asked. It also closes out pr-loop: that spec's AC-9 results and its `implemented` status.
5. **A new push of migration changes voids the label** (after the first review). The `migration-review` job removes the label itself, so the approval really is gone: the check judges state (is the label there?), not the event that started the run. Only a human re-adds it. The job needs `pull-requests: write` for this. It runs only for this repository's own PRs, because PRs from forks get a read-only token. Chosen after the second review showed that, with the label left in place, any later event (another label, `reopened`, a README-only push) turned the check green again.
6. **`guard-merge`'s label rule is text-only.** A GraphQL `addLabelsToLabelable` call with a label ID gets past it. The required check and the label removal are the real control. After the first retro (AC-14), the rule looks at what a command does, not at the words it contains:
   - `-l`/`--label` count only on `gh pr create`, `gh pr edit`, `gh issue create` and `gh issue edit` (and the `new` alias of `create`);
   - `gh label` counts only for `create`, `edit` and `clone`;
   - `gh api` on a `…/labels` path counts only when it writes: `-X`/`--method` POST, PUT or PATCH, or any `-f`, `-F`, `--field`, `--raw-field` or `--input` (gh then sends a POST). `--input` is denied even without the label text, because the file can't be read. After AC-16, so is a `-F`/`--field` value read from a file (`=@`), and the method is the last `-X`/`--method`, as gh reads it. Known limit: a `-X` or `-F` grouped with another short flag (`-iXPOST`, `-iF labels[]=@f`) isn't recognised, on `main` before AC-16 or after. The hook matches text, so some spelling will always get past it; the required check is the control.

   Its deny message names the label rule (AC-15).

7. **The CI reviewer runs without the sandbox** (after PR #9, product owner's choice). GitHub's runners block the nested user namespace the sandbox's seccomp step needs, so `pr-review.yml` passes `--settings '{"sandbox":{"enabled":false}}'` in `claude_args`. The action's `settings` input didn't work: it ranks below the project's `.claude/settings.json`, and the next run failed with "Sandbox required but unavailable … socat not installed". Command-line settings outrank project settings. The reviewer is still limited by:
   - a throwaway VM;
   - a read-only tool allowlist (`git diff/log/show`, `gh pr diff`, `gh pr comment`);
   - `contents: read` and `pull-requests: write`;
   - `.claude/` loaded from the base branch.

   Local sessions keep the sandbox, which fails closed. The bubblewrap install and AppArmor steps were removed from CI.

## Dependencies

- `hooks`: `guard-env` narrowing changes hooks AC-15; the sandbox takes over enforcement as hooks Decision 5 planned.
- `pr-loop`: `guard-merge` gains the label rule; `pr-review.yml` gains the sandbox packages and `--max-turns`; the ruleset gains `migration-review`.
- `subagents`: every agent gains `maxTurns`.
- `skills`: `add-migration` gains the label step.
