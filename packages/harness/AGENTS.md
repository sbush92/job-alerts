# packages/harness — AGENTS.md

Dev-only tests that check the repository's agent configuration, so a broken agent definition fails `pnpm check` like broken code does. Not imported by any app.

Package: `@job-alerts/harness`. Root rules in `/AGENTS.md` still apply. Specs: `docs/specs/subagents.md`, `docs/specs/skills.md`.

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

## Conventions

- Keep agent frontmatter flat (`key: value`, `tools` comma-separated). The parser doesn't read nested YAML.
- Changing an agent's role, tools or model is a behaviour change: update `docs/specs/subagents.md` and these tests in the same change.
- Skill frontmatter is flat too (`name`, `description`). Skill bodies may name only `pnpm` scripts and repo paths that exist.
- Hooks checks go here when that harness step is built.
