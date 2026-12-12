# AGENTS.md

Job-alerts: users add career-page URLs with include/exclude keywords; a worker polls the pages, extracts postings, and emails deduplicated alerts for new matching jobs. A dashboard shows watch status and health.

- Product and technical source of truth: `job-notification-app-project-plan.md`.
- Build the **MVP tier only** unless the user or a roadmap gate says otherwise.
- Each package has its own `AGENTS.md`. Read it before you edit that package.

## Status

Bootstrapping. The check harness (`docs/specs/fast-feedback.md`), the test tiers (`docs/testing.md`), `packages/shared`, `packages/db` and the worker runtime (`apps/worker`, no product processor yet) work. `apps/api` and `apps/web` don't exist yet. Commands marked _planned_ don't exist yet. If you need one, say so in your report and don't treat it as passing.

## Commands

Node 26 (from `.nvmrc`) and pnpm (pinned in `packageManager`).

```bash
pnpm install                          # install workspace, set up the pre-commit hook
pnpm check                            # format, lint, typecheck, unit tests (must pass before done)
pnpm format                           # fix formatting
pnpm lint                             # ESLint
pnpm typecheck                        # tsc at root + each package's typecheck script
pnpm test                             # Vitest unit + fixture tiers, all packages (no network)
pnpm test:int                         # Vitest *.int.test.ts against local Postgres + Redis
pnpm exec vitest run <path>           # one test file
pnpm --filter @job-alerts/<pkg> <script>   # run one package's script
docker compose up -d --wait           # local Postgres (host port 5433) + Redis (6379)
pnpm db:generate                      # create a migration from schema changes (no database needed)
pnpm db:migrate                       # apply migrations to DATABASE_URL (local only)
pnpm db:readonly-role                 # create/update the SELECT-only Postgres role for the postgres MCP server (local only)
pnpm retro:collect --since YYYY-MM-DD # summarize merged PRs for the weekly retro (read-only, needs `gh` logged in)
pnpm dev                              # worker in watch mode (web and api: planned)
pnpm test:e2e                         # Playwright, focused flows only (first: pnpm exec playwright install chromium)
```

Run the narrowest check first (one package, one test file), then `pnpm check`. The pre-commit hook and CI both run `pnpm check`. Don't bypass the hook with `--no-verify`.

A new package needs a `package.json` named `@job-alerts/<name>`, a `tsconfig.json` extending `../../tsconfig.base.json`, and a `typecheck` script (`tsc -p tsconfig.json`). Its `*.test.ts` files are picked up automatically. Run `pnpm install` once after adding it: pnpm checks that `node_modules` matches the workspace before any script runs.

## Architecture map

```text
apps/web        Next.js dashboard (UI only; talks to api over HTTP)
apps/api        Fastify + Zod: auth, watches, keywords, dashboard reads
apps/worker     BullMQ consumer: fetch → extract → diff → match → email
packages/shared Zod schemas, types, queue job payloads, keyword matching rules
packages/db     Drizzle schema, migrations, DB client
packages/test-utils  Dev-only: fixture loader, network guard for tests
packages/harness     Dev-only: tests that check repo config (.claude/agents) and the ESLint dependency rules
packages/retro       Dev-only: summarizes the week's merged PRs through gh for the weekly retro
e2e             Playwright end-to-end tests (*.e2e.ts)
docs/specs      One spec per feature, with acceptance criteria
test-fixtures/careers-pages   Saved HTML/JSON pages for extractor tests
```

Dependency rules:

- Apps may import from `packages/*`. Apps never import from each other.
- `web` never touches the database or Redis directly.
- Only `worker` makes outbound requests to career pages or sends email.
- Web, API and worker deploy independently. A slow or failing career page must never block web or API.

Stack: Next.js, Tailwind, shadcn/ui · Fastify, Zod · PostgreSQL, Drizzle · BullMQ on Redis · Resend · Vitest, Playwright · Pino, Sentry.

## Conventions

- **Specs first:** follow `docs/specs/README.md`. Start a spec from `_template.md`, and implement only specs with `status: approved`. Name each test after its criterion (`it('AC-3: …')`).
- **One worktree per session:** each Claude session works in its own git worktree under `.claude/worktrees/` (start with `claude --worktree`, or have the session enter one), never in the shared checkout. Parallel sessions in one checkout share uncommitted files and the current branch, so one session's branch switch or commit can carry another's work. A new worktree has no `node_modules`: run `pnpm install` in it first.
  - The sandbox can't run `pnpm install` there (pnpm's store lock is read-only), and it can't fast-forward a worktree when the change touches `.claude/` (read-only to Bash). Ask the human to run `pnpm install` or `git merge --ff-only origin/main` in the worktree from their own terminal. Don't try workarounds.
- **Keep changes small and focused.** Leave unrelated fixes out.
- **Follow existing patterns.** Where none exists, choose the simplest maintainable TypeScript.
- **Validate inputs** with Zod schemas from `packages/shared`. Don't duplicate them per app.
- **Schema changes go through new migrations** in `packages/db`. Never edit or delete a migration that may have been applied.
- **Tests run offline:** use fixtures and mocks, never live sites or services. A guard fails any unit test that reaches a non-local host. Pick the lowest test tier that proves the criterion: see `docs/testing.md`.
- **Prefer existing tooling** over adding dependencies.

## Subagents

Spec-driven work uses four subagents in `.claude/agents/` (spec: `docs/specs/subagents.md`). The main session runs them in order. Subagents never start other subagents.

1. **`planner`** (read-only): give it the approved spec path. It returns a plan with an AC → test map. In the MVP phase a human approves the plan.
2. **`test-writer`**: give it the spec path and the plan. It writes failing `AC-n:` tests and fixtures only.
3. **`implementer`**: give it the spec path, the plan and the test files. It writes source until `pnpm check` passes. It never edits tests, fixtures or acceptance criteria, and stops to report a test it thinks is wrong.
4. **`reviewer`** (read-only): give it **only** the spec path and the base ref (e.g. `main`). Don't pass a summary, the plan or your reasoning; it reads the diff itself.

Send blocking findings back to `implementer` (or `test-writer` for test gaps) and review again. After 2 review rounds that still have blocking findings, stop and ask a human.

## Limits

Every cap on an agent run, in one place (spec: `docs/specs/guardrails.md`).

| Limit             | Where                               | Value                                                   |
| ----------------- | ----------------------------------- | ------------------------------------------------------- |
| Subagent turns    | `maxTurns` in `.claude/agents/*.md` | planner 40, test-writer 60, implementer 80, reviewer 50 |
| CI reviewer turns | `--max-turns` in `pr-review.yml`    | 30                                                      |
| Review rounds     | `AGENTS.md` Subagents               | 2, then ask a human                                     |
| CI fix rounds     | `open-pr` skill                     | 2, then ask a human                                     |
| Stop check        | `stop-check.ts`                     | blocks once                                             |
| CI job time       | `timeout-minutes`                   | 10 to 15                                                |

When a subagent hits `maxTurns`, its output is marked partial. Treat that as a stop: report and ask before resuming.

## Guardrails

Limits that the operating system, Claude Code's permissions and GitHub enforce (spec: `docs/specs/guardrails.md`).

- **Sandbox:** the Bash sandbox is on in `.claude/settings.json` and fails closed, so a session won't start without its packages. On Linux and WSL2 run `sudo apt-get install bubblewrap socat`. Sandboxed commands write only inside the repo, the temp directory and `~/.local/state/fnm_multishells`, and reach only npm and GitHub hosts; any other host prompts a human.
- **Excluded commands** run outside the sandbox but still go through permissions and hooks: `docker`, `sg docker`, `git push`, `git fetch`, `git pull`, `pnpm install`, `pnpm test:int`, `pnpm test:e2e`, `pnpm db:migrate`, `pnpm db:readonly-role`, `pnpm dev`.
- **Permission rules:** `allow` for routine read and check commands; `ask` for edits to `.claude/settings.json`, `.claude/hooks/**`, `.claude/agents/**`, `.github/workflows/**` and `packages/db/migrations/**`; `deny` for `.env` files (not `.env.example`), `gh pr merge` and `drizzle-kit push`. Bypass permissions mode is disabled.
- **No production credentials:** none in the repo, a `.env` file or an agent's shell. Credential variables (`GITHUB_MCP_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`) are hidden from sandboxed commands. A harness test scans tracked files for credential shapes. GitHub secret scanning and push protection stay on.
- **Migration label:** the required `migration-review` check fails a PR that changes `packages/db/migrations` unless a human added the `migration-reviewed` label after reading the SQL. Agents never add it. The check also fails if an existing migration file is edited or deleted. A push that adds or changes a migration after the label was applied fails the check until a human re-applies the label.
- **Git inside the sandbox:** `.git/config` and `.claude/` (settings, hooks, skills, agents) are read-only to Bash.
  - Branch with `git switch --no-track -c <branch> origin/main`, and push with `git push origin <branch>` (no `-u`).
  - `git stash`, a rebase, and a switch to a branch whose `.claude/` files differ all fail halfway. Recover with `git reset -q` then `git restore .`. To set work aside, copy the files to `$TMPDIR`. If a `.claude/` file is in the way, do the other branch's work in a clone under `$TMPDIR`.
  - Stage named files and commit with `git commit -F <file>`. Never use `git commit -a`: it sets `GIT_INDEX_FILE`, which breaks the hooks tests in the pre-commit check.
- **CI reviewer:** runs with the sandbox off (`--settings` in `claude_args`, guardrails Decision 7), because GitHub's runners can't start it. It loads `.claude/` from the base branch, so a change to settings or hooks reaches CI only after it merges.
- **Optional, personal:** to refuse unlisted hosts without asking, set `sandbox.network.strictAllowlist: true` in `~/.claude/settings.json`. Claude Code ignores it in repo settings.

## Hooks

Claude Code hooks in `.claude/settings.json` run scripts from `.claude/hooks/` (spec: `docs/specs/hooks.md`).

- `guard-env.ts` (before Read/Edit/Write/NotebookEdit/Grep/Bash): denies any access to `.env` and `.env.*` files, except `.env.example`. This is blocked by design. It covers paths, Grep globs, and Bash commands that name a `.env` file directly or through quoting, brace expansion or a dot-file glob (a Bash word whose file name starts with `.` and contains `*?[{` is denied only if, with braces expanded, it can match a `.env` file name: `.e*` and `.[e]nv` are denied; `.eslint*`, `jq '.jobs[]'` and `--template '{{.number}}'` are allowed). `--env-file` flags are allowed. Any internal error blocks the call (exit 2). It prevents accidents; it is not a security boundary (spec Decision 5).
- `guard-merge.ts` (before Bash): denies `gh pr merge`, auto-merge, `gh pr review --approve`, merge API calls, `git push` to `main` or with force flags, and adding the `migration-reviewed` label (`--label`/`--add-label` on `gh pr`/`gh issue` create, new (alias of create) or edit, `gh label` create, edit or clone, and `gh api` writes to a `/labels` path; removing it and reading it are allowed). Merging and migration review are human steps.
- `after-edit.ts` (after Edit/Write): formats the file with Prettier, then typechecks the owning package. Type errors come back as `file:line` with the TS code.
- `stop-check.ts` (on Stop): if the tree has uncommitted changes, runs `pnpm check`. It blocks the stop once on failure, then allows it with a warning.

Each hook runs through `.claude/hooks/run.sh`. Claude Code starts hooks in a bare `/bin/sh` without your shell profile, so the launcher uses `node` from PATH or else finds it through fnm and `.nvmrc`. If a hook can't find Node, the `.env` guard blocks every tool: unlock with `! mv .claude/settings.json .claude/settings.json.off`.

Run `/hooks` in Claude Code to see them. To disable one, remove it from `.claude/settings.json` (a human decision).

## Skills

Repeatable procedures live in `.claude/skills/<name>/SKILL.md`. Invoke one with `/<name>`, or the model applies it automatically when its description fits the task.

- `write-spec`: a feature needs a spec. Produces a `draft` from `_template.md`; a human approves it.
- `add-migration`: any change to `packages/db/src/schema.ts`. Generated migration, flagged for human review.
- `open-pr`: finished spec work needs a pull request. Opens it from the template, watches CI, handles the reviewer's comment, hands the merge to a human.
- `add-extractor`: a new or broken career-page extractor. Fixture, failing test, then code. Stops until `posting-extraction` exists.
- `retro`: the weekly retro. Collects the week's PR data, finds the root cause of each human fix, writes the lessons into rules, skills and tests.

## Learning loop

The harness improves from its own mistakes (spec: `docs/specs/learning-loop.md`).

- Every Monday the `retro` workflow (`.github/workflows/retro.yml`) opens an issue "Retro: week of <date>" with the output of `pnpm retro:collect`. No model runs there.
- A human runs `/retro` in a session, reading the issue. The skill records the week in `docs/retros/<YYYY>-W<ww>.md` and the lessons log in `docs/retros/README.md`.
- Small fixes (an `AGENTS.md` line, a skill step) go in the retro's own PR. Behaviour changes and new tests get a spec through `write-spec`.
- A human approves and merges the PR. A retro never edits a test to make it pass, weakens a guardrail without the human agreeing, or edits an approved spec's acceptance criteria.

## Connected tools

MCP servers in `.mcp.json` (spec: `docs/specs/connected-tools.md`). Use them to check facts instead of guessing. Approve them once per person in `/mcp`.

- `github`: read issues, pull requests and CI runs for this repo. Use it instead of guessing what an issue says or why CI failed. Read-only: the token is fine-grained and read-only, and the server gets `X-MCP-Readonly: true` and a toolset limit. Writes stay with `gh`, only when asked. Setup: export `GITHUB_MCP_TOKEN` in your own shell (a fine-grained, read-only token for this repository only; never put it in a file, including `~/.bashrc`, and keep it out of shell history: `read -rs GITHUB_MCP_TOKEN && export GITHUB_MCP_TOKEN`).
- `postgres`: query the local dev database to check what a change actually wrote. Read-only two ways: the server runs in restricted mode, and it connects as a SELECT-only role. Setup: `docker compose up -d --wait`, then `pnpm db:readonly-role` (idempotent, local URLs only). Override the connection with `MCP_DATABASE_URI`.
- `playwright`: open a page and look at UI changes. Headless, throwaway profile, limited to `localhost` and `127.0.0.1` origins (not a security boundary). Serve the page locally first.
- Sentry comes with the Observability row, once the apps send errors. There is no `sentry` entry yet.

## Definition of done

A change is done when every applicable item holds:

1. An approved spec exists in `docs/specs/`, every acceptance criterion has a passing `AC-n:` test, and the spec's status is updated.
2. `pnpm check` passes. Report the exact commands you ran and their results.
3. Schema changes have a new migration, flagged for human review.
4. Watch-loop changes test the baseline, no-change, new-posting, keyword match/exclude, duplicate and page-failure paths.
5. The diff contains no secrets, `.env` files, generated noise or unrelated edits.
6. The report states any unresolved risks or skipped checks.

Don't claim success before validation is complete.

## Boundaries

- Never read, print or modify secret values. Never commit `.env` files or credentials.
- Never connect to production systems or add production credentials.
- Don't add or remove users, watches, DB rows or external resources unless the task requires it.
- No destructive Git (`reset --hard`, `checkout --`, force push) without explicit approval.
- Don't push, merge or open PRs unless asked. Every migration needs human review.
- Ask before acting when product behaviour is ambiguous in a way that changes scope.

## Pull requests

Explain what behaviour changed and why. Include test evidence and any migration details. The PR body follows `.github/pull_request_template.md`.

The loop: when asked, the agent opens the PR with the `open-pr` skill; CI runs `check`, `e2e` and `integration`; the reviewer agent (`.github/workflows/pr-review.yml`) posts one comment; a human merges. Agents never merge, enable auto-merge or approve; the `guard-merge` hook blocks it. See `docs/specs/pr-loop.md`.

- `.github/CODEOWNERS` requests review from the maintainers (sbush92, hutchibw, waifupillowz) on every PR. Reviews are requested, not required. GitHub skips the author, so agent PRs go to the other two (spec: `docs/specs/review-assignment.md`).
- `main` uses a GitHub merge queue: a human adds an approved PR to the queue, and the queue re-runs `check`, `e2e`, `integration` and `migration-review` on the PR merged with `main` before it lands. Workflows behind required checks must also trigger on `merge_group`, or queued PRs wait forever. Queue a stacked PR only after its base has merged and GitHub has retargeted it to `main`.
- Merge only after every check has finished. Merging while a run is still going, or past a red check, puts what it would have caught on `main` (PR #8, fixed in #9).
- When a required check fails for an infrastructure reason (a missing secret, a broken CI step), fix it in its own PR first. A check that is red by default stops being trusted.
- This repository uses SHA-256 object IDs: `actions/checkout` must be v7 or later.
