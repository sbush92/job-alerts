---
status: implemented
phase: Foundations
packages: [all]
---

# Fast feedback

## Problem

The agent loop (spec → tests → code) only works if checking a change is cheap and the same everywhere. See the plan's AI-led development harness, "Fast feedback" row: one `pnpm check` command (typecheck, lint, unit tests) that runs in about a minute locally, in a pre-commit hook and in CI.

## Scope

**In:**

- A pnpm workspace (`apps/*`, `packages/*`) with pinned Node and pnpm versions.
- `pnpm check`, which runs formatting, lint, typecheck and unit tests, and fails on the first broken step.
- A pre-commit hook that runs `pnpm check`.
- A GitHub Actions workflow that runs `pnpm check` on pull requests and on pushes to `main`.

**Out (and where it goes instead):**

- Application packages and their code: `monorepo-bootstrap` and feature specs.
- Playwright end-to-end tests in CI: added by `pr-loop` (the `e2e` job), before any web flow.
- Format-on-edit and other agent hooks: the harness "Hooks" layer.

## Behaviour

| Step       | Tool                                                                | Command             |
| ---------- | ------------------------------------------------------------------- | ------------------- |
| Formatting | Prettier                                                            | `pnpm format:check` |
| Lint       | ESLint (flat config, typescript-eslint)                             | `pnpm lint`         |
| Typecheck  | `tsc --noEmit` at the root and in each package's `typecheck` script | `pnpm typecheck`    |
| Unit tests | Vitest, with one project per package                                | `pnpm test`         |

`pnpm check` runs these in the order above, cheapest first. New packages are picked up automatically: a package under `apps/*` or `packages/*` gets typechecked if it has a `typecheck` script, and its `*.test.ts` files run under Vitest. No root config change is needed.

## Acceptance criteria

These are verified by the procedure below rather than by Vitest, because they test the harness itself. Record the results in the PR.

- **AC-1:** Given a clean checkout after `pnpm install`, when `pnpm check` runs, then it exits 0.
- **AC-2:** Given a file with a formatting violation, when `pnpm check` runs, then it exits non-zero and names the file.
- **AC-3:** Given a lint error (e.g. an unused variable), when `pnpm check` runs, then it exits non-zero and names the file and rule.
- **AC-4:** Given a type error in a workspace package, when `pnpm check` runs, then it exits non-zero.
- **AC-5:** Given a failing Vitest test in a workspace package, when `pnpm check` runs, then it exits non-zero.
- **AC-6:** Given a warm install on the developer machine, when `pnpm check` runs on the current repo, then it finishes in under 60 seconds.
- **AC-7:** Given a new package under `packages/*` with a `typecheck` script and a `*.test.ts` file, when `pnpm check` runs, then the package is typechecked and its tests run, with no root config change.
- **AC-8:** Given a staged change that fails `pnpm check`, when `git commit` runs, then the commit is blocked.
- **AC-9:** Given a pull request or a push to `main`, when CI runs, then it installs with `--frozen-lockfile` on the Node version from `.nvmrc` and fails if `pnpm check` fails.

**Verification procedure:** for AC-2 to AC-5 and AC-7, add a temporary throwaway package or file that breaks one step, run `pnpm check`, confirm the result, then delete it. For AC-8, attempt a commit with a broken staged file. For AC-9, check the workflow file and the first CI run.

**Verification results** (2026-12-08, in the sandbox, on `main` at `1527850` plus a throwaway package `packages/zz-probe`, deleted afterwards):

| AC   | Result                                                                                                                                                                                                                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AC-1 | `pnpm check` exit 0: format, lint, typecheck, 20 test files and 364 tests.                                                                                                                                                                                                                                         |
| AC-2 | A badly formatted `src/fmt.ts`: exit 1, Prettier names `packages/zz-probe/src/fmt.ts`.                                                                                                                                                                                                                             |
| AC-3 | An unused variable: exit 1, ESLint names `packages/zz-probe/src/lint.ts` and `@typescript-eslint/no-unused-vars`.                                                                                                                                                                                                  |
| AC-4 | A string assigned to a `number`: exit 1, `src/types.ts(1,14): error TS2322` from the package's `typecheck`.                                                                                                                                                                                                        |
| AC-5 | A failing test: exit 1, `FAIL \|zz-probe\| src/fail.test.ts > probe fails`.                                                                                                                                                                                                                                        |
| AC-6 | 14.7 seconds warm, against a 60-second limit.                                                                                                                                                                                                                                                                      |
| AC-7 | The new package was typechecked (`packages/zz-probe typecheck: Done`) and its test ran (21 files, 365 tests) with no root config change. It must be linked with `pnpm install` first: pnpm checks that `node_modules` matches the workspace before running scripts, and that install can't run inside the sandbox. |
| AC-8 | A commit with the type error staged: exit 1 from the pre-commit hook; `HEAD` unchanged.                                                                                                                                                                                                                            |
| AC-9 | `ci.yml` runs on `pull_request` and on `push` to `main`, installs with `pnpm install --frozen-lockfile` on Node from `.nvmrc`, and runs `pnpm check`. The last 5 push runs on `main` passed (up to `1527850`).                                                                                                     |

## Decisions

- **Prettier + ESLint**, not Biome: the most common setup, best supported by Next.js and by AI assistants.
- **Non-type-aware ESLint rules** for speed. `tsc` already catches type errors.
- **husky** for the pre-commit hook.
- **Node 26 LTS**, pinned in `.nvmrc` and `engines`. pnpm pinned through `packageManager`.

## Dependencies

- `monorepo-bootstrap`: adds the first packages that this harness checks.
