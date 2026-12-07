---
status: implemented
phase: Foundations
packages: [harness]
---

# Hooks

## Problem

Agents forget rules that live only in prose: formatting, type errors that surface only at `pnpm check`, "never touch `.env`", and finishing with a green check. See the plan's AI-led development harness, "Hooks" row: format and typecheck after every edit, block edits to `.env` files, and run tests before a session ends. Hooks enforce what the agent might forget.

## Scope

**In:**

- Claude Code hooks in `.claude/settings.json` (checked in), calling small TypeScript scripts in `.claude/hooks/` that Node 26 runs directly. No `jq` (not installed) and no new dependencies.
- **After every `Edit` or `Write`:** format the file with Prettier, then typecheck the package that owns it.
- **Before any file tool or Bash command:** block anything that reads or writes a `.env` file (`.env`, `.env.local`, `.env.production`, …). `.env.example` stays allowed.
- **When Claude finishes a turn (`Stop`):** run `pnpm check` if the working tree has uncommitted changes, and send failures back to Claude.
- Tests for the hook scripts in `packages/harness`, run by `pnpm check`.

**Out (and where it goes instead):**

- A permission allowlist and sandboxing: the "Guardrails" step.
- `SubagentStop` checks: the `test-writer` leaves tests red on purpose, and the `implementer` already runs `pnpm check` itself.
- Lint after every edit: `pnpm check` at `Stop` covers it. ESLint per file adds about a second per edit for little gain.
- Blocking edits to applied migrations: a later hook, once a migration has been applied outside tests.

## Behaviour

| Event         | Matcher                                       | Script                        | Does                                                                                                                                                                                                                                                                                   | On problem                                                                                                                                                                                 |
| ------------- | --------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PreToolUse`  | `Read\|Edit\|Write\|NotebookEdit\|Grep\|Bash` | `.claude/hooks/guard-env.ts`  | Denies a file tool whose path is a `.env` file, a Grep whose path or glob could reach one, and a Bash command that names one (including by a glob such as `.env*`), except `.env.example`. The `--env-file` and `--env-file-if-exists` flags that load env into a process are allowed. | Denies with a reason naming the rule. If the script itself fails, the tool call is blocked (fails closed).                                                                                 |
| `PostToolUse` | `Edit\|Write`                                 | `.claude/hooks/after-edit.ts` | Runs Prettier on the edited file (skips files Prettier ignores or can't parse). For a `.ts` file, runs `tsc -p` on the owning package's `tsconfig.json`, or the root one for root files.                                                                                               | Type errors go back to Claude (exit 2) with `file:line` and the TS code. The edit itself stays.                                                                                            |
| `Stop`        | —                                             | `.claude/hooks/stop-check.ts` | If `git status --porcelain` is empty, does nothing. Otherwise runs `pnpm check`.                                                                                                                                                                                                       | First failure: blocks the stop (exit 2) and sends the failing output's tail to Claude. If Claude still can't fix it (`stop_hook_active` is true), allows the stop and shows you a warning. |

Measured costs on this machine: Prettier on one file 0.16 s; `tsc -p` 0.4 s (shared) to 1.6 s (worker or root); `pnpm check` 7 s.

The Stop script runs its check command from the `JOB_ALERTS_STOP_CHECK` environment variable when set, so its tests don't run `pnpm check` from inside `pnpm check`.

## Acceptance criteria

Test file: `packages/harness/src/hooks.test.ts` unless stated. Tests run the scripts as child processes with a synthetic stdin payload, against temporary files. No test writes inside the repository (AC-18), so an interrupted run can't break the next `pnpm check`. AC-8 tests a live session, so it is checked by the procedure below; record the result in the PR.

- **AC-1:** Given `.claude/settings.json`, when the harness test runs, then it parses, and registers exactly the three hooks above with their events and matchers. Each command runs a script that exists in `.claude/hooks/`, and the `.env` guard fails closed.
- **AC-2:** Given a `Read`, `Edit`, `Write` or `NotebookEdit` payload whose path is `.env`, `apps/worker/.env.local` or `.env.production`, when `guard-env` runs, then it denies the call with a reason that mentions `.env`. For `.env.example` or `src/env.ts`, it allows it.
- **AC-3:** Given a Bash payload, when `guard-env` runs, then it denies `cat .env`, `echo X >> .env`, `cp .env.example .env`, `sed -i s/a/b/ apps/worker/.env.local` and `grep KEY .env.production`. It allows `cat .env.example`, `node --env-file-if-exists=../../.env src/main.ts`, `pnpm dev` and `git status`.
- **AC-4:** Given an `Edit` payload for a badly formatted `.ts` or `.md` file, when `after-edit` runs, then the file is rewritten in Prettier style and the script exits 0. A file Prettier ignores (`packages/db/migrations/…`) or can't parse is left unchanged, and the script exits 0.
- **AC-5:** Given an `Edit` payload for a `.ts` file with a type error in a workspace package, when `after-edit` runs, then it exits 2 and its stderr names the file, line and TS error code. For a `.ts` file without errors, or a non-TS file, it exits 0 with no stderr.
- **AC-6:** Given a clean working tree, when `stop-check` runs, then it exits 0 without running the check command.
- **AC-7:** Given uncommitted changes and a check command that fails, when `stop-check` runs with `stop_hook_active: false`, then it exits 2 with the tail of the check output on stderr. With `stop_hook_active: true`, it exits 0 and prints a `systemMessage` saying the check is still failing. With a passing check command, it exits 0.
- **AC-8:** Given a Claude Code session in this repo, when Claude edits a file badly formatted, tries to edit `.env`, and ends a turn with a failing test, then the file is formatted, the `.env` edit is denied, and the stop is blocked once with the failure shown. _(procedure)_
- **AC-9:** Given the new tests, when `pnpm check` runs, then it exits 0 in under 60 seconds.
- **AC-10:** Given `.claude/settings.json`, when each registered command runs from a bare `/bin/sh` without the user's profile (PATH `/usr/bin:/bin`, so a Node installed by fnm is not on it), then the guard denies a `.env` read and allows `git status`, `after-edit` formats a file, and `stop-check` runs its check command. _(Added during implementation: hooks run in a bare shell, and a missing `node` locked every session out.)_

AC-11 to AC-14 were added after review. They close gaps in the `.env` guard and the launcher.

- **AC-11:** Given a `Grep` payload whose `path` is `.env` or `apps/worker/.env.local`, or whose `glob` could match a `.env` file (`.env*`, `**/.env.*`), when `guard-env` runs, then it denies the call. A Grep with `path: "apps"` and `glob: "*.ts"`, or with `path: ".env.example"`, is allowed.
- **AC-12:** Given a Bash payload with a shell glob that could match a `.env` file (`cat .env*`, `cat .en?`, `head .e*`, `cat apps/worker/.env.*`, `cat .[e]nv`), when `guard-env` runs, then it denies the call. `ls *.ts` and `cat docs/*.md` are allowed.
- **AC-13:** Given a `node` on PATH whose major version differs from `.nvmrc`, and fnm installed, when a registered hook command runs, then the launcher uses fnm's Node and the hook works. Without fnm, the test is skipped.
- **AC-14:** Given an `Edit` payload for a file outside `CLAUDE_PROJECT_DIR`, when `after-edit` runs, then the file is left unchanged and the script exits 0 with no output.

AC-15 to AC-18 were added after the second review (Decision 4).

- **AC-15:** Given a Bash payload, when `guard-env` runs, then it first removes quotes and backslashes from each word, and denies any word whose file name starts with `.`, contains a glob character (`*`, `?`, `[`, `{`) and, read as a glob with braces expanded, can match a `.env` file name: `.env`, `.env.local`, `.env.production`, `.env.development.local`, or `.env.<suffix>`, where `<suffix>` is the word's text after its last dot. (Narrowed on 2026-12-06 by guardrails AC-9. Before that, every dot-leading glob word was denied, which also blocked `jq '.jobs[]'` and Go templates.) Denied: `cat .*.development`, `cat .en?.test`, `cat .e*.staging`, `cat .e''nv`, `cat .e""nv`, `cat .\env`, `cat .en{v,}`. Allowed: `ls *.ts`, `cat docs/*.md`, `ls .claude/*`, `cat .env.example`, `git status`.
- **AC-16:** Given a `Grep` payload whose `glob` could match a `.env` file under ripgrep's rules (a wildcard also matches a leading dot), when `guard-env` runs, then it denies the call. Denied: `*.local`, `*env*`, `.*`, `**/*.production`, `*.development`. Allowed: `*.ts`, `**/*.md`, `src/**`.
- **AC-17:** Given a payload that is not valid JSON, when `guard-env` runs, then it exits 2. Given no usable Node (PATH `/usr/bin:/bin`, no fnm), when `run.sh` runs, then it exits 2. The guard then blocks even without `onFailure`.
- **AC-18:** Given the hooks tests, when they run, then they create no files inside the repository. Tests that need the repo's Prettier config and tsconfigs run `after-edit` (and AC-10's registered commands) against a throwaway project under `os.tmpdir()`: copies of the Prettier config, `.prettierignore`, `.nvmrc`, `tsconfig.base.json` and a small package with its own `tsconfig.json`, with `node_modules` and `.claude` linked to the repo's, and `CLAUDE_PROJECT_DIR` pointing at it. The test checks that `git status --porcelain` is the same before and after the suite. _(Reworded before implementation: the first wording asked Prettier and tsc to ignore the test files, which contradicted AC-4 and AC-5.)_

AC-19 was added after the third review (Decision 5).

- **AC-19:** Given a Bash payload whose brace expansion has a `.env` file as one of its options (`cat {.env,x}`, `cat {x,.env}`, `cat apps/worker/{.env.local,}`), when `guard-env` runs, then it denies the call. `cat {a,b}.ts` and `ls src/{api,web}` are allowed.

**Known limits** (Decision 5). The guard reads the command as text and can't fully model the shell. A command that builds the name at run time, such as `f=.en; cat ${f}v` or `cat $(printf .en)v`, gets past it. A Grep over a whole folder (`path: "src"`) could reach a `.env` inside it if ripgrep searches hidden files. Both go to the Guardrails step, where Claude Code's permission deny rules and the sandbox enforce file access below the text level. The AC-15 narrowing tests a glob against one suffix only, so a word like `.e*.local.bak` (which could match `.env.local.bak`) is allowed by the text check. The sandbox's `.env` read denials cover it (see `guardrails.md`).

**Verification procedure:** for AC-8, in a session after this lands (hooks load at session start, or after opening `/hooks`): make a formatting error with Edit and confirm the file is fixed; try to Edit `.env` and confirm the denial; break a test, end the turn, and confirm the stop is blocked once. Then revert.

## Decisions

Resolved with the product owner on 2026-12-06.

1. **Typecheck waits** for the result after each `.ts` edit (about 0.4 to 1.6 s), so type errors arrive right after the edit that caused them.
2. **The `.env` guard blocks reads and writes**, for file tools and Bash. `.env.example` and the `--env-file` flags stay allowed. Copying `.env.example` to `.env` is done by the user (`! cp .env.example .env`).
3. **Stop runs `pnpm check` and blocks once** on failure, then allows the stop with a warning.
4. **Bash globs on dot files are denied outright** (decided after the second review). The guard doesn't try to work out which names a glob could match: any Bash word whose file name starts with `.` and contains a glob character is denied. The cost is that rare harmless commands such as `ls .eslint*` are blocked too. **Replaced on 2026-12-06 by guardrails AC-9:** with the sandbox and `Read` deny rules enforcing `.env` access below the text level, a dot-leading glob word is now denied only if it can match a `.env` file name (see AC-15).
5. **The guard prevents accidental access; it is not a security boundary** (decided after the third review). It catches every direct way of naming a `.env` file: paths, globs, quoting and brace expansion. It doesn't chase shell constructs that build a name at run time. Enforcement against a determined agent belongs to the Guardrails step (permission deny rules and sandboxing). See Known limits under the acceptance criteria.

## Dependencies

- `fast-feedback`: `pnpm check` is the Stop check.
- `subagents` and `skills`: hooks apply to subagent tool calls too (formatting and the `.env` guard). The Stop check applies to the main session only.
- Guardrails step (later): permission allowlist and sandbox.
