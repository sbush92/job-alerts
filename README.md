# Job Alerts

Job Alerts is a mobile-friendly job notification app that watches career pages, finds newly posted jobs that match user keywords, and sends deduplicated email alerts shortly after a new match is discovered.

The project also serves as a testbed for an AI-led development workflow: specifications, fixtures, automated checks, subagents, and pull-request review live in the repository.

New here, or new to AI coding tools? Start with [Getting started](#getting-started).

## MVP goal

The MVP delivers one reliable loop:

1. A user signs in with an email magic link.
2. The user adds a career-page URL and include/exclude keywords.
3. The scheduler checks each watch periodically.
4. The worker extracts postings and compares them with previously stored postings.
5. The user receives an email for a new posting that matches their keywords.

The first check for a watch records existing postings as a baseline and does not send alerts for them.

### MVP success criteria

- Watch 20 real career pages for two weeks.
- Detect at least 90% of new postings.
- Keep duplicate alerts below 1%.
- Deliver matching alerts within 15 minutes of the next scheduled poll.

## Features

### MVP

- Email magic-link sign-in
- Create, edit, pause, and delete watches
- Career-page URL, include keywords, and exclude keywords
- Baseline existing postings on the first fetch
- Posting deduplication and keyword matching
- Alert emails containing the job title, link, and matched keyword
- Dashboard status including last checked and last change
- One-click email unsubscribe

### Planned for v1

- Auto-detect and read Greenhouse, Lever, Ashby, and Workable feeds
- Read schema.org `JobPosting` markup
- Use Playwright as a JavaScript-rendered-page fallback
- Daily digest and per-watch frequencies
- Location, remote, and seniority filters
- Page-health alerts when a watch fails
- Installable PWA support and web push

### Later

- LLM-assisted extraction for unknown page layouts
- Resume-based match scoring
- Slack, Discord, and SMS notifications
- Browser extension
- Billing and watch limits

## Architecture

The repository is planned as a TypeScript monorepo with three deployable pieces:

```text
Web (Next.js) --> API (Fastify) --> PostgreSQL
                         |
                         v
                    Redis / BullMQ
                         |
                         v
              Worker: fetch -> extract -> diff -> email
```

| Area          | Planned technology                                  | Responsibility                                  |
| ------------- | --------------------------------------------------- | ----------------------------------------------- |
| Web           | Next.js, React, TypeScript, Tailwind CSS, shadcn/ui | Dashboard, watch management, authentication UX  |
| API           | Fastify, Zod                                        | Typed watch and keyword APIs                    |
| Worker        | Separate Node.js/TypeScript process                 | Fetch, extract, deduplicate, match, and notify  |
| Database      | PostgreSQL, Drizzle ORM                             | Users, watches, postings, and watch health      |
| Queue         | BullMQ on Redis                                     | Scheduling, retries, backoff, and rate limiting |
| Email         | Resend                                              | Transactional alert emails                      |
| Observability | Pino, Sentry                                        | Logs and error monitoring                       |
| PWA           | Serwist                                             | Installation and service-worker support         |

The web application and API manage user-facing state. A scheduler queues one check per watch, while the worker performs slower fetching and extraction work independently so a broken or slow career page cannot block the website.

## Watch check flow

For every scheduled watch check:

1. Read the watch configuration and fetch strategy.
2. Fetch with plain HTTP when possible.
3. Extract postings in this order:
   - Hiring-platform JSON feeds
   - Schema.org `JobPosting` markup
   - CSS-selector rules
   - LLM-assisted extraction later
4. On the first successful fetch, save existing postings and stop without emailing.
5. On later fetches, diff extracted postings against saved postings.
6. Store unchanged and newly saved postings quietly.
7. Match new postings against include/exclude keywords.
8. Send one deduplicated email for each matching posting.

A broken, blocked, or unreliably changing page should update watch health rather than silently producing a false no-change result.

## Recommended stack

- **Frontend:** Next.js, React 19, TypeScript, Tailwind CSS, shadcn/ui, TanStack Query, React Hook Form, Zod, and Serwist
- **Backend:** Fastify, TypeScript, Zod
- **Data:** PostgreSQL and Drizzle ORM
- **Jobs:** BullMQ and Redis
- **Fetching:** Plain HTTP first, Playwright only for JavaScript-rendered pages
- **Email:** Resend
- **Testing:** Vitest and Playwright
- **Hosting:** Vercel for web; Railway or Fly.io for API, worker, PostgreSQL, and Redis

The plan deliberately favors a single TypeScript monorepo so web and worker code can share types and validation.

## Scraping etiquette

The worker must apply scraping safeguards from the start:

- Honour `robots.txt`.
- Identify the bot in a descriptive `User-Agent`.
- Rate-limit requests per domain.
- Cache responses with ETag and Last-Modified headers.
- Prefer official hiring-platform feeds where available.
- Use Playwright only when plain HTTP cannot obtain the postings.
- Cap concurrent browser sessions.
- Review a site's terms before adding a new site type or parser.

These controls reduce blocking risk, hosting cost, duplicate requests, and legal exposure.

## Project structure

A pnpm monorepo. The harness, `packages/shared`, `packages/db` and the worker runtime work; `apps/api` and `apps/web` hold only their agent instructions until their specs are built.

```text
apps/
  web/                 # Next.js dashboard (planned)
  api/                 # Fastify API (planned)
  worker/              # BullMQ worker: fetch, extract, diff, match, email
packages/
  shared/              # Zod schemas, types, queue payloads, keyword matching
  db/                  # Drizzle schema, migrations, DB client
  test-utils/          # Dev-only: fixture loader, network guard for tests
  harness/             # Dev-only: tests for the agent config and repo rules
  retro/               # Dev-only: summarizes merged PRs for the weekly retro
e2e/                   # Playwright end-to-end tests
docs/
  specs/               # Feature specifications and acceptance criteria
  retros/              # Weekly retro notes and the lessons log
  testing.md           # Test tiers and fixtures
test-fixtures/
  careers-pages/       # Saved HTML and JSON career-page fixtures
.claude/               # Claude Code settings, hooks, subagents and skills
.github/               # CI workflows, PR template, CODEOWNERS
```

Each app and package has its own `AGENTS.md` with its commands and rules.

## Getting started

This guide takes you from a fresh Linux workstation to your first change made with Claude Code, the AI coding assistant this repository is built around. It assumes you know a terminal and Git, but not AI tools. Allow about an hour.

It was written for Ubuntu 24.04 (Debian works the same). Windows users: run everything inside WSL2 Ubuntu, not in PowerShell, and see the WSL2 notes in steps 3 and 4.

### 1. What you're setting up

| Tool                          | Why this repository needs it                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| Git 2.42 or later, GitHub CLI | Source control. The repository uses SHA-256 object IDs, which older Git can't clone.                  |
| fnm, Node 26, pnpm            | Run the TypeScript code. fnm installs the Node version in `.nvmrc`; pnpm is pinned in `package.json`. |
| Docker                        | Local Postgres and Redis for integration tests and the worker, and the Postgres MCP server.           |
| bubblewrap, socat             | The Linux sandbox that Claude Code runs commands in. The repository refuses to start without it.      |
| Claude Code                   | The AI assistant. It reads the code, runs commands and edits files when you ask it to.                |
| A Claude account              | Claude Code needs a Claude Pro, Max, Team or Enterprise plan, or an Anthropic Console account.        |

### 2. System packages, Git and the GitHub CLI

```bash
sudo apt-get update
sudo apt-get install -y git curl unzip ca-certificates bubblewrap socat
git --version                      # must be 2.42 or later
```

Install the GitHub CLI by following [cli.github.com](https://github.com/cli/cli/blob/trunk/docs/install_linux.md) (the "Debian, Ubuntu" section), then sign in. Choose GitHub.com, HTTPS, and "Login with a web browser":

```bash
gh auth login
gh auth setup-git                  # lets git push over HTTPS with the same login
```

Set your Git identity if you haven't before:

```bash
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
```

Reviewers check that commits are signed (GitHub shows them as Verified). Sign with an SSH key:

```bash
ssh-keygen -t ed25519 -C "you@example.com"          # skip if ~/.ssh/id_ed25519 exists
gh auth refresh -s admin:ssh_signing_key
gh ssh-key add ~/.ssh/id_ed25519.pub --type signing --title "$(hostname) signing"
git config --global gpg.format ssh
git config --global user.signingkey ~/.ssh/id_ed25519.pub
git config --global commit.gpgsign true
```

### 3. Docker

Install Docker Engine with Docker's [Ubuntu instructions](https://docs.docker.com/engine/install/ubuntu/), then let your user run it without `sudo`:

```bash
sudo usermod -aG docker "$USER"
# Log out and back in (or restart WSL with `wsl --shutdown` from Windows), then:
docker run --rm hello-world
```

WSL2: Docker Desktop for Windows with "WSL integration" turned on for your distro also works. Either way, `docker run --rm hello-world` inside Ubuntu must succeed.

### 4. Node and pnpm

Install fnm (a Node version manager), open a new terminal so your shell picks it up, then install Node 26 and pnpm:

```bash
curl -fsSL https://fnm.vercel.app/install | bash
# open a new terminal
fnm install 26
fnm default 26
node --version                     # v26.x
npm install --global pnpm@12.26.0  # the version in package.json "packageManager"
```

Node 26 doesn't ship Corepack, so install pnpm through npm as above. Use fnm rather than `apt install nodejs`: Claude Code's hooks find Node through fnm (`.claude/hooks/run.sh`), and if they can't find it, every Claude Code tool is blocked.

WSL2: if `which node` shows a path under `/mnt/c/`, Windows' Node is shadowing fnm's. Make sure the fnm lines in `~/.bashrc` come after anything that adds Windows paths, or remove Windows Node from your WSL `PATH`.

### 5. Clone and install the project

```bash
gh repo clone sbush92/job-alerts
cd job-alerts
pnpm install                       # also installs the Git pre-commit hook
cp .env.example .env               # local, non-secret defaults; never commit .env
docker compose up -d --wait        # Postgres on host port 5433, Redis on 6379
pnpm db:migrate                    # create the tables in the local database
pnpm exec playwright install --with-deps chromium   # browser for end-to-end tests (asks for sudo)
```

Postgres listens on host port 5433 so it doesn't clash with a Postgres installed on 5432. Set `POSTGRES_PORT` (and the port in `DATABASE_URL` in `.env`) to change it.

### 6. Check that everything works

```bash
pnpm check                         # format, lint, typecheck, unit tests
pnpm test:int                      # integration tests against Postgres and Redis
pnpm test:e2e                      # Playwright end-to-end tests
pnpm dev                           # worker in watch mode; Ctrl+C to stop
```

`pnpm check` must pass before anything is committed; the pre-commit hook runs it for you. If all four work, the project side is done.

### 7. Install Claude Code and sign in

```bash
curl -fsSL https://claude.ai/install.sh | bash
# open a new terminal
claude --version
claude doctor                      # checks the install
```

Start it from the repository folder:

```bash
cd ~/job-alerts                    # wherever you cloned it
claude
```

The first time, it opens a browser to sign in to your Claude account, then asks whether you trust this folder. Say yes: that lets it load the project's settings in `.claude/` and the instructions in `AGENTS.md`. See the [Claude Code docs](https://code.claude.com/docs/en/overview) for plans and other ways to sign in.

If it won't start and mentions the sandbox, `bubblewrap` or `socat` is missing (step 2). The repository turns the sandbox on and doesn't run without it.

For real work, give every Claude session its own git worktree, a separate copy of the repository on its own branch under `.claude/worktrees/`. Two sessions in one folder share uncommitted files and the current branch, so one session's commit can sweep up the other's work.

```bash
cd ~/job-alerts
claude --worktree                  # starts the session in a new worktree
```

A new worktree has no `node_modules`. Claude's sandbox can't write pnpm's package store, so install from your own terminal, in the folder Claude reports (`.claude/worktrees/<name>`):

```bash
cd ~/job-alerts/.claude/worktrees/<name> && pnpm install
```

The sandbox also can't update the `.claude/hooks/` files of a worktree, so to bring a worktree up to date with `main`, run `git merge --ff-only origin/main` in it from your own terminal.

### 8. Connect Claude to GitHub, the database and the browser (optional, recommended)

`.mcp.json` defines three MCP servers. MCP servers are plug-ins that let Claude look things up instead of guessing. Claude Code asks you to approve them the first time it starts here; type `/mcp` in a session to see or approve them later.

- **postgres** lets Claude read the local database. Create its read-only login once (Docker must be running): `pnpm db:readonly-role`.
- **playwright** lets Claude open `localhost` pages in a headless browser. Nothing to set up.
- **github** lets Claude read issues, pull requests and CI runs. It needs a token:
  1. On GitHub: Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.
  2. Repository access: only `sbush92/job-alerts`. Permissions, all **read-only**: Contents, Issues, Pull requests, Actions (Metadata is added automatically).
  3. Before starting `claude`, load it into your shell without writing it to a file or your history:

     ```bash
     read -rs GITHUB_MCP_TOKEN && export GITHUB_MCP_TOKEN   # paste the token, press Enter
     claude
     ```

     Do this in each new terminal. Never put the token in `.bashrc`, `.env` or any other file.

### 9. Working with Claude Code

You talk to Claude in plain English at the `>` prompt. It reads files, runs commands and proposes edits, and it asks you before anything risky. A few things to know:

- **Be specific.** "Add a fixture for the Acme careers page and a failing extractor test" works better than "fix scraping". Name files, specs and acceptance criteria when you know them.
- **Ask questions first.** "Explain how the worker processes a watch check" or "What does `docs/specs/watch-check.md` require?" is a good way to learn the codebase.
- **Permission prompts.** When Claude wants to do something not pre-approved (edit a file, run an unfamiliar command, reach a website), it asks. Read the prompt and answer. Pressing `Esc` stops Claude mid-task.
- **It can be wrong.** Claude writes plausible code that isn't always correct. Read its diffs (`git diff`) and make sure `pnpm check` passed before you trust them.
- **Useful commands** in a session: `/help`, `/clear` (start a fresh conversation), `/mcp`, `/hooks`, and the repository's skills below. Type `/` to see them all.
- **Exit** with `/exit` or `Ctrl+D`.

How this repository expects work to flow (details in [AGENTS.md](AGENTS.md)):

1. **Spec first.** Every feature needs an approved spec in `docs/specs/`. Ask Claude to `/write-spec` for a new one; a human (you) reviews it and sets `status: approved`.
2. **Build it with subagents.** Ask Claude to implement an approved spec, for example "Implement `docs/specs/posting-extraction.md` using the planner, test-writer, implementer and reviewer subagents." It plans, writes failing tests named `AC-n: …`, writes the code until `pnpm check` passes, and reviews its own diff. You approve the plan before it builds.
3. **Open a pull request** with `/open-pr`. CI runs the checks, an AI reviewer posts a comment, and a human merges. Claude never merges.

Other skills: `/add-migration` (database schema changes), `/add-extractor` (career-page parsers), `/retro` (the weekly retro).

### 10. Safety rails you'll run into

These are on purpose. Don't work around them; if one blocks real work, raise it with the team.

- Claude can't read or edit `.env` files (`.env.example` is fine). Keep secrets out of the repository and out of Claude's reach.
- Claude's commands run in a sandbox: they can only write inside the repository and the temp folder, and only reach npm and GitHub. Anything else prompts you.
- Claude can't merge pull requests, approve them, push to `main`, force-push, or add the `migration-reviewed` label. Those are human steps.
- Edits to `.claude/settings.json`, `.claude/hooks/`, `.claude/agents/`, `.github/workflows/` and database migrations always ask you first.
- Every Claude edit is formatted and typechecked automatically, and Claude runs `pnpm check` before it finishes.

### Troubleshooting

| Symptom                                                | Fix                                                                                                                                                                                                      |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every Claude tool call is blocked, mentioning `run.sh` | The hooks can't find Node 26. Check `fnm list` shows 26 and `fnm default 26` is set. To unlock in an emergency, type `! mv .claude/settings.json .claude/settings.json.off` in Claude and undo it after. |
| `permission denied` on the Docker socket               | You aren't in the `docker` group yet: log out and back in after `usermod` (step 3).                                                                                                                      |
| `pnpm` reports the wrong version or a lockfile error   | Run `pnpm --version` inside the repository; it should match `packageManager` in `package.json`. Then `pnpm install`.                                                                                     |
| Port 5433 or 6379 already in use                       | Something else uses it. Stop it, or set `POSTGRES_PORT` as in step 5.                                                                                                                                    |
| `git clone` fails mentioning the object format         | Your Git is older than 2.42. Upgrade it.                                                                                                                                                                 |
| The `github` MCP server shows as failed in `/mcp`      | `GITHUB_MCP_TOKEN` isn't exported in the terminal you started `claude` from (step 8).                                                                                                                    |

## Local development

Day-to-day commands, once [Getting started](#getting-started) is done. The monorepo is bootstrapped with `packages/shared`, `packages/db` and the worker runtime; the API and web app come with later specs. [AGENTS.md](AGENTS.md) lists every command.

```bash
docker compose up -d --wait         # start Postgres and Redis
pnpm dev                            # worker in watch mode
pnpm exec vitest run <path>         # one test file
pnpm check                          # must pass before every commit
pnpm test:int                       # integration tests, needs Docker
pnpm test:e2e                       # Playwright
docker compose down                 # stop Postgres and Redis (data is kept)
```

Environment variables and service setup must be documented in package-specific readmes before application code is added.

Do not commit environment files or credentials.

## Quality gates

The harness uses fast feedback and the following test pyramid:

- Vitest unit and integration tests
- Saved HTML/JSON fixture tests for extractors
- Playwright end-to-end tests
- Repository-wide `pnpm check` for formatting, linting, and typechecking
- CI checks for pull requests

Extractor tests should use saved fixtures instead of live websites whenever possible. Core watch-loop tests must cover baseline creation, no-change fetches, new postings, keyword matches and exclusions, duplicates, and page failures.

## AI-led development workflow

The repository follows a specs-first workflow:

1. Write a feature spec in `docs/specs/` with measurable acceptance criteria.
2. Turn the acceptance criteria into focused tests.
3. Implement the smallest complete change.
4. Run local checks and relevant end-to-end tests.
5. Review the diff and open a pull request.
6. CI and reviewer agents verify the change.
7. A human approves and merges database changes and other high-impact work.

Planned agent roles include a planner, implementer, reviewer, and test writer. An agent should be able to plan, build, test, and verify within the repository with a single check command.

## Roadmap

| Phase                        | Scope                                                                             | Exit gate                                                           |
| ---------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Foundations and harness      | Monorepo, CI, local Docker setup, database schema, saved career-page fixtures     | An agent opens passing CI without human edits                       |
| MVP: core loop               | Magic-link sign-in, watch management, fetchers, extraction, diff, matching, email | First live alert, then five users watching twenty pages             |
| v1: coverage and reliability | Platform feeds, Playwright fallback, health alerts, digest, filters               | Two clean weeks with at least 90% detection and under 1% duplicates |
| Mobile and polish            | PWA, onboarding, accessibility, performance, privacy and unsubscribe audit        | Launch checklist complete                                           |
| Later                        | LLM extraction, browser extension, resume scoring                                 | Prioritize from beta usage                                          |

## Risks

- Career-page layouts change and extraction can fail silently.
- Sites may block bots or prohibit scraping.
- Duplicate alerts or alert floods can cause unsubscribes.
- Email delivery can be affected by sender authentication and spam filtering.
- Headless browsers are slow and expensive.
- Agent-generated code can be plausible but incorrect.

Mitigation includes saved fixtures, health checks, stable deduplication keys, the extraction priority above, plain HTTP before Playwright, rate limits, SPF/DKIM/DMARC, and human review.

## Open decisions

- Is this a personal tool, portfolio project, or product?
- How many watches and users should the MVP support?
- Should alerts require all keywords or allow partial keyword matches?
- Which language area is the highest learning priority?
- Is the target start date of December 14, 2026 realistic?

## Repository guidance

See [AGENTS.md](AGENTS.md) for repository conventions, architecture rules, workflow, safety boundaries, and validation expectations.

See [job-notification-app-project-plan.md](job-notification-app-project-plan.md) for the full product plan, source options, roadmap, risks, and milestones.
