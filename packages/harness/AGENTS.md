# packages/harness — AGENTS.md

Dev-only tests that check the repository's agent configuration, so a broken agent definition fails `pnpm check` like broken code does. Not imported by any app.

Package: `@job-alerts/harness`. Root rules in `/AGENTS.md` still apply. Specs: `docs/specs/subagents.md`, `docs/specs/skills.md`, `docs/specs/hooks.md`, `docs/specs/connected-tools.md`, `docs/specs/pr-loop.md`, `docs/specs/guardrails.md`, `docs/specs/review-assignment.md`.

## Commands

```bash
pnpm exec vitest run --project harness
pnpm --filter @job-alerts/harness typecheck
```

## Map

- `agents.ts`: `loadAgents` and `parseAgent` for `.claude/agents/*.md`.
- `agents.test.ts`: the `subagents` spec's AC-1 to AC-6.
- `frontmatter.ts`: `parseFrontmatter`, the flat `key: value` parser shared by agents and skills.
- `skills.ts`: `loadSkills` and `SkillDefinition` for `.claude/skills/<dir>/SKILL.md`.
- `skills.test.ts`: the `skills` spec's AC-1 to AC-6 and Decision 3.
- `hooks.test.ts`: the `hooks` spec's AC-1 to AC-7 and AC-10 to AC-19 (AC-8 is a live-session procedure, AC-9 is the `pnpm check` run); runs the hook commands against a throwaway project under the system temp dir and the scripts in `.claude/hooks/` as child processes.
- `pr-loop.test.ts`: the `pr-loop` spec's harness criteria (AC-1 to AC-8): PR template, `open-pr` skill, `ci.yml`, `pr-review.yml`, `AGENTS.md`, and the `guard-merge` hook run as a child process.
- `guardrails.test.ts`: the `guardrails` spec's AC-1 to AC-8, AC-10 and AC-13 to AC-16: sandbox and permission rules in `.claude/settings.json`, the credential scan of `git ls-files`, `maxTurns` caps, the `migration-review` workflow and `.github/scripts/migration-review.sh` (run against temp git repos), and the `guard-merge` label rule (what it allows and denies, and the deny reason). AC-9 lives in `hooks.test.ts`.
- `learning-loop.test.ts`: the `learning-loop` spec's harness criteria (AC-6 to AC-8, AC-11): the `retro` skill, `docs/retros/`, the `AGENTS.md` section and commands, and `.github/workflows/retro.yml`. The `collect` logic is tested in `packages/retro`.
- `review-assignment.test.ts`: the `review-assignment` spec's harness criteria (AC-1 to AC-3): `.github/CODEOWNERS`, the reviewer checklist in the PR template, and the `AGENTS.md` Pull requests section.
- `mcp.test.ts`: the `connected-tools` spec's harness criteria (AC-1 to AC-5, AC-8, AC-10): reads `.mcp.json` and `AGENTS.md` only, never starts a server.

## Conventions

- Keep agent frontmatter flat (`key: value`, `tools` comma-separated). The parser doesn't read nested YAML.
- Changing an agent's role, tools or model is a behaviour change: update `docs/specs/subagents.md` and these tests in the same change.
- Skill frontmatter is flat too (`name`, `description`). Skill bodies may name only `pnpm` scripts and repo paths that exist.
- A test that runs a repo script as a child process starts it from a clean env. Drop `GIT_*`, plus the GitHub Actions variables `GITHUB_EVENT_NAME`, `GITHUB_EVENT_PATH` and `GITHUB_OUTPUT`: in CI they describe the real PR event. Set them explicitly in the cases that need one (see `cleanEnv` in `guardrails.test.ts`).
