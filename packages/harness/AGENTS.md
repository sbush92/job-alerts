# packages/harness — AGENTS.md

Dev-only tests that check the repository's agent configuration, so a broken agent definition fails `pnpm check` like broken code does. Not imported by any app.

Package: `@job-alerts/harness`. Root rules in `/AGENTS.md` still apply. Spec: `docs/specs/subagents.md`.

## Commands

```bash
pnpm exec vitest run --project harness
pnpm --filter @job-alerts/harness typecheck
```

## Map

- `agents.ts`: `loadAgents` and `parseAgent` for `.claude/agents/*.md`.
- `agents.test.ts`: the `subagents` spec's AC-1 to AC-6.

## Conventions

- Keep agent frontmatter flat (`key: value`, `tools` comma-separated). The parser doesn't read nested YAML.
- Changing an agent's role, tools or model is a behaviour change: update `docs/specs/subagents.md` and these tests in the same change.
- Skills (`.claude/skills`) and hooks checks go here when those harness steps are built.
