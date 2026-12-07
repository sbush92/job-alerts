---
status: implemented
phase: Foundations
packages: [harness, db]
---

# Connected tools (MCP)

## Problem

An agent that can't look at the real system guesses. It guesses what an issue says, what rows a watch check wrote, and whether a page renders. See the plan's AI-led development harness, "Connected tools (MCP)" row: GitHub for issues and pull requests, read-only Postgres on the dev database, Playwright for checking the UI, and Sentry for errors, so that the agent verifies its own work instead of guessing.

## Scope

**In:**

- A checked-in `.mcp.json` with one entry per server, available to everyone who clones the repo. Claude Code asks each person to approve project servers once.
- **GitHub** (remote server, read-only): issues, pull requests and CI runs for this repository.
- **Postgres** (local dev database only, read-only): [Postgres MCP Pro](https://github.com/crystaldba/postgres-mcp) in `restricted` mode, connected as a new SELECT-only role.
- **Playwright** ([`@playwright/mcp`](https://github.com/microsoft/playwright-mcp)): a headless browser with a throwaway profile, pointed at local URLs, for checking UI changes.
- **Sentry**: see open question 4.
- `pnpm db:readonly-role`: creates or updates the read-only role on the local dev database. It is idempotent and refuses non-local URLs.
- Tests in `packages/harness` that check `.mcp.json`: no literal secrets, pinned versions, read-only settings present, and Postgres pointed at the local Compose service.
- An `AGENTS.md` section saying when to use each tool.

**Out (and where it goes instead):**

- Writing to GitHub through MCP (comments, PRs, merges). Writes stay with `gh`, and only when the user asks (`AGENTS.md` Boundaries).
- Any database other than the local dev database: test, shared and production databases are excluded.
- Wiring Sentry into the apps: the "Observability" row of the MVP.
- Permission allowlists for MCP tools: the Guardrails step.

## Behaviour

| Server       | Runs as                                                                                                                                      | Read-only how                                                                                                                                                                                                                   | Credentials                                                                                                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github`     | Remote HTTP, `https://api.githubcopilot.com/mcp/`                                                                                            | Header `X-MCP-Readonly: true` (GitHub drops write tools), and toolsets limited by `X-MCP-Toolsets: issues,pull_requests,actions,repos`.                                                                                         | `Authorization: Bearer ${GITHUB_MCP_TOKEN}`, a fine-grained token in your own shell environment with read-only access to this repository. Never in the file.                           |
| `postgres`   | `docker run -i --rm --network job-alerts_default … crystaldba/postgres-mcp:<pinned> --access-mode=restricted` (stdio)                        | Two layers. The server's restricted mode runs read-only transactions with a time limit. The role itself can only `SELECT`, with `default_transaction_read_only = on` and `statement_timeout = 5s`, so the database enforces it. | Local defaults like `docker-compose.yml` (not secrets): `postgresql://job_alerts_readonly:job_alerts_readonly@postgres:5432/job_alerts`, overridable through `${MCP_DATABASE_URI:-…}`. |
| `playwright` | `npx -y @playwright/mcp@<pinned> --browser chromium --headless --isolated --allowed-origins "http://localhost:*;http://127.0.0.1:*"` (stdio) | Not applicable. The origin allowlist keeps the agent on local apps by default, but Playwright documents that it is not a security boundary.                                                                                     | None.                                                                                                                                                                                  |

The read-only role is created by `pnpm db:readonly-role`. It runs `CREATE ROLE … LOGIN` if the role is missing, then grants `CONNECT`, `USAGE` on `public`, `SELECT` on all tables, and default privileges so future tables are readable too. It is not a Drizzle migration: roles belong to the server rather than the schema, and the test database is recreated on every `pnpm test:int` run. Run it again after a migration only if the default privileges were lost (they aren't, normally).

## Acceptance criteria

Test file: `packages/harness/src/mcp.test.ts` unless stated. AC-9 tests a live session, so it is checked by the procedure below; record the result in the PR.

- **AC-1:** Given `.mcp.json`, when the harness test runs, then it parses and has exactly the servers in the Behaviour table (plus `sentry` if open question 4 says so), each with a `type` or `command` Claude Code accepts.
- **AC-2:** Given `.mcp.json`, when it is scanned, then no value contains a literal credential: header values and `env` values are either `${VAR}` references or local defaults that match `docker-compose.yml`, and nothing matches a GitHub, Sentry or generic token pattern (`ghp_`, `github_pat_`, `sntrys_`, long base64).
- **AC-3:** Given the `github` entry, then it is `type: http` to `https://api.githubcopilot.com/mcp/`, sends `X-MCP-Readonly: true` and `X-MCP-Toolsets` with exactly `issues,pull_requests,actions,repos`, and authorises with `Bearer ${GITHUB_MCP_TOKEN}`.
- **AC-4:** Given the `postgres` and `playwright` entries, then each pins an exact version (a Docker tag that isn't `latest`, an npm version that isn't `@latest`); Postgres runs with `--access-mode=restricted` on the `job-alerts_default` network; Playwright runs with `--browser chromium`, `--headless`, `--isolated` and an allowlist of only `localhost` and `127.0.0.1` origins.
- **AC-5:** Given the Postgres connection string's default, then its host is the Compose service `postgres` (or `localhost`/`127.0.0.1`), its user is `job_alerts_readonly`, and its database is the dev database from `docker-compose.yml`.
- **AC-6:** Given a local database URL, when `pnpm db:readonly-role` runs twice, then both runs exit 0, and the role can `SELECT` from `watch` but gets a permission error on `INSERT`, `UPDATE`, `DELETE`, `CREATE TABLE` and `SET default_transaction_read_only = off; INSERT …`. Test file: `packages/db/src/readonly-role.int.test.ts`. It runs against its own migrated scratch database on the test server, not the shared test database: grants rewrite catalog rows that other test files touch at the same time (for example `TRUNCATE`), which made Postgres report "tuple concurrently updated".
- **AC-7:** Given a non-local URL (for example `postgres://u:p@db.example.com/x`), when the role script runs, then it refuses before connecting, like `prepareTestDatabase`.
- **AC-8:** Given `AGENTS.md`, then a "Connected tools" section names each server, when to use it, that it is read-only, and how to set `GITHUB_MCP_TOKEN` and run `pnpm db:readonly-role`.
- **AC-9:** Given a new Claude Code session with the project servers approved, `GITHUB_MCP_TOKEN` set and Compose running, when the agent lists this repository's open pull requests, runs `select count(*) from watch` through `postgres`, and opens a local page with `playwright`, then all three succeed; and an attempted `insert` through `postgres` fails. _(procedure)_
- **AC-10:** Given the new tests, when `pnpm check` runs, then it exits 0 and no test makes a network call or starts an MCP server.

**Verification procedure (AC-9):** in a new session after this lands, approve the project servers when prompted (or through `/mcp`). Then ask for the open PRs, a `count(*)` from `watch`, a screenshot of a page served from `localhost`, and an `insert` that must fail. Record the four results in the PR.

**AC-9 result (2026-12-06).** The user set up the token and the role and tested the servers in a live session. The servers were then checked from a fresh login shell:

- **Claude Code health check:** `claude mcp list` showed `github`, `postgres` and `playwright` all connected.
- **Each server was driven over MCP, using the commands from `.mcp.json`:**
  - **github:** 25 tools, none of which write (`X-MCP-Readonly` works). `list_pull_requests` returned no open PRs, which is correct: #1 to #4 are merged, as `state: all` showed.
  - **postgres:** `execute_sql` ran as `job_alerts_readonly` and counted 0 rows in `watch`. An `insert`, and a `set_config` that tried to switch read-only off, were both rejected by restricted mode ("Error validating query"). The role's own refusal is proven by AC-6.
  - **playwright:** opened `http://127.0.0.1:8099/` (page title "Directory listing for /"). A navigation to `https://example.com/` was blocked by the origin allowlist (`net::ERR_BLOCKED_BY_CLIENT`).
- **Fixes found by this check:**
  - `@playwright/mcp` defaults to a system Google Chrome, which isn't installed, so `--browser chromium` was added (Decision 3).
  - Its page snapshots go to `.playwright-mcp/` in the working directory, which is now in `.gitignore` and `.prettierignore`.

## Decisions

Resolved with the product owner on 2026-12-06.

1. **GitHub uses a fine-grained read-only token**, `GITHUB_MCP_TOKEN`, set in your own shell profile. It is limited to this repository, with read-only Contents, Issues, Pull requests, Actions and Metadata. The server's read-only header is a second layer, so even a misbehaving agent can't write. Writes stay with `gh`, only when asked.
2. **Postgres MCP runs in Docker**, `crystaldba/postgres-mcp` pinned by tag and digest, on the Compose network. Nothing new to install.
3. **Playwright uses its own Chromium.** The live check uses a page from a local static server until `apps/web` exists.
4. **Sentry is deferred** to the MVP "Observability" row. When the apps send errors to Sentry, add the remote server with OAuth and only the `inspect` skill. Until then, `.mcp.json` has no `sentry` entry (AC-1).

## Dependencies

- `monorepo-bootstrap`: `docker-compose.yml`, the dev database and `assertLocalDatabaseUrl`.
- `hooks`: MCP tools are not covered by the `.env` guard. None of these servers reads local files: Playwright blocks `file://` by default.
- Guardrails step (later): permission rules for MCP tools.
