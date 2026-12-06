# packages/test-utils — AGENTS.md

Dev-only helpers shared by every package's tests: the career-page fixture loader and the network guard. Never import it from production code.

Package: `@job-alerts/test-utils`. Root rules in `/AGENTS.md` still apply. Spec: `docs/specs/test-pyramid.md`. Usage: `docs/testing.md`.

## Commands

```bash
pnpm --filter @job-alerts/test-utils test
pnpm --filter @job-alerts/test-utils typecheck
```

## Map

- `fixtures.ts`: `listFixtures`, `loadFixture`, `checkFixture` and the Zod schemas for `test-fixtures/careers-pages/`.
- `network.ts`: pure helpers (`isLocalHost`, `NetworkAccessBlockedError`). Safe to import.
- `network-guard.ts`: installs the guard when imported. Only the root `vitest.config.ts` loads it, as a setup file.

## Conventions

- Add a package that uses the loader as a `devDependency` (`"@job-alerts/test-utils": "workspace:*"`).
- Don't import `network-guard.ts` from tests or from `index.ts`. Importing it has side effects.
- When `posting-extraction` defines the `Posting` shape in `packages/shared`, make `expectedPostingSchema` match it.
