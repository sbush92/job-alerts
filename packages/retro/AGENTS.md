# packages/retro — AGENTS.md

Dev-only. Reads the week's merged PRs through `gh` and prints a markdown summary for the weekly retro. Not imported by any app.

Package: `@job-alerts/retro`. Root rules in `/AGENTS.md` still apply. Spec: `docs/specs/learning-loop.md`.

## Commands

```bash
pnpm retro:collect --since YYYY-MM-DD [--until YYYY-MM-DD]   # default: the 7 days before today; needs `gh auth login`
pnpm --filter @job-alerts/retro test
pnpm --filter @job-alerts/retro typecheck
```

## Map

- `src/collect.ts`: pure `summarizePr` and `renderSummary` over `gh`'s JSON.
- `src/cli.ts`: `run(argv, gh)` validates dates (exit 2 on bad input), calls `gh` and renders. `gh` is injected, so tests use a fake.
- `src/bin/collect.ts`: the `pnpm retro:collect` entry. Wires the real `gh` with `execFile`.
- `test-fixtures/`: saved `gh` JSON for the CLI tests.

## Rules

- Read-only: only `gh pr list`, `gh pr view` and `gh run list`. Never a write command.
- `gh pr view --json commits` has no parent count. A commit counts as a merge if `parents` is 2 or more, or its headline starts with `Merge `.
- Tests run offline with a fake `gh`; never call the real one.
