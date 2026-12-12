import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, matchesGlob } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from './agents.ts';
import { parseFrontmatter } from './frontmatter.ts';
import { loadSkills } from './skills.ts';

const read = (rel: string): string => readFileSync(join(REPO_ROOT, rel), 'utf8');

// ---- settings helpers ----------------------------------------------------------

interface Settings {
  sandbox?: Record<string, unknown>;
  permissions?: {
    allow?: string[];
    ask?: string[];
    deny?: string[];
    disableBypassPermissionsMode?: string;
  };
  [key: string]: unknown;
}

const settings = (): Settings => JSON.parse(read('.claude/settings.json')) as Settings;

/** First value stored under `key` anywhere inside `value`. */
function findKey(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (key in record) return record[key];
  for (const child of Object.values(record)) {
    const hit = findKey(child, key);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** Splits `Tool(specifier)` into its parts; a bare `Tool` has no specifier. */
function parseRule(rule: string): { tool: string; spec: string | undefined } {
  const m = /^(\w+)(?:\((.*)\))?$/s.exec(rule.trim());
  return { tool: m?.[1] ?? '', spec: m?.[2] };
}

/**
 * Does a file rule (`Read(**\/x)`, `Edit(.claude/hooks/**)`) match a project-relative path?
 * Assumptions (gitignore-like, simplified): a leading `/` or `./` means project root; a
 * pattern with no `/` matches at any depth; matching uses Node's path.matchesGlob.
 */
function fileRuleMatches(rule: string, tool: string, path: string): boolean {
  const { tool: t, spec } = parseRule(rule);
  if (t !== tool || spec === undefined) return false;
  let pattern = spec.replace(/^\.\//, '').replace(/^\/+/, '');
  if (!pattern.includes('/')) pattern = `**/${pattern}`;
  const patterns = [pattern];
  if (pattern.endsWith('/')) patterns.push(`${pattern}**`);
  return patterns.some((p) => matchesGlob(path, p));
}

/**
 * Does a Bash rule match a command? `Bash(git diff:*)` and `Bash(git diff *)` are prefix
 * rules; `*` elsewhere is a wildcard; otherwise the match is exact.
 */
function bashRuleMatches(rule: string, command: string): boolean {
  const { tool, spec } = parseRule(rule);
  if (tool !== 'Bash') return false;
  if (spec === undefined || spec === '*') return true;
  const escape = (s: string) => s.replace(/[.+^${}()|[\]\\?]/g, '\\$&');
  const prefix = /^(.*?)(?::\*| \*)$/s.exec(spec);
  const source = (prefix ? prefix[1]! : spec).split('*').map(escape).join('.*');
  return new RegExp(prefix ? `^${source}(?:\\s.*)?$` : `^${source}$`, 's').test(command);
}

const ruleMatchesFile = (rules: string[], tool: string, path: string) =>
  rules.some((r) => fileRuleMatches(r, tool, path));
const ruleMatchesBash = (rules: string[], command: string) =>
  rules.some((r) => bashRuleMatches(r, command));

// ---- AC-1 ----------------------------------------------------------------------

describe('guardrails', () => {
  describe('sandbox', () => {
    const sandbox = () => settings().sandbox;

    it('AC-1: the sandbox is on, fails closed and lets the model opt nothing out', () => {
      const s = sandbox();
      expect(s, 'sandbox block in .claude/settings.json').toBeDefined();
      expect(s!['enabled']).toBe(true);
      expect(s!['failIfUnavailable']).toBe(true);
      expect(s!['allowUnsandboxedCommands']).toBe(false);
    });

    it('AC-1: allowedDomains is exactly the five GitHub and npm hosts', () => {
      const domains = findKey(sandbox(), 'allowedDomains');
      expect(Array.isArray(domains), 'allowedDomains array').toBe(true);
      expect((domains as string[]).slice().sort()).toEqual(
        [
          'registry.npmjs.org',
          'github.com',
          'api.github.com',
          'codeload.github.com',
          '*.githubusercontent.com',
        ].sort(),
      );
    });

    it('AC-1: credentials.envVars denies the three credential variables', () => {
      const credentials = (sandbox() ?? {})['credentials'];
      expect(credentials, 'sandbox.credentials').toBeDefined();
      const envVars = findKey(credentials, 'envVars');
      expect(Array.isArray(envVars), 'envVars array').toBe(true);
      for (const name of ['GITHUB_MCP_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']) {
        const entries = (envVars as unknown[]).filter(
          (e) => e && typeof e === 'object' && (e as { name?: unknown }).name === name,
        );
        expect(entries, name).toEqual([{ name, mode: 'deny' }]);
      }
    });

    it('AC-1: excludedCommands is exactly the listed commands', () => {
      const excluded = (sandbox() ?? {})['excludedCommands'];
      expect(Array.isArray(excluded), 'excludedCommands array').toBe(true);
      const normalized = (excluded as string[]).map((c) => c.replace(/(?::\*| \*)$/, '').trim());
      expect(normalized.slice().sort()).toEqual(
        [
          'docker',
          'sg docker',
          'git push',
          'git fetch',
          'git pull',
          'pnpm install',
          'pnpm test:int',
          'pnpm test:e2e',
          'pnpm db:migrate',
          'pnpm db:readonly-role',
          'pnpm dev',
        ].sort(),
      );
    });

    it('AC-1: writes are limited to the repo, the temp dir and the fnm shell links', () => {
      const filesystem = (sandbox() ?? {})['filesystem'] as Record<string, unknown> | undefined;
      expect(filesystem, 'sandbox.filesystem').toBeDefined();
      expect(filesystem!['allowWrite']).toEqual(['~/.local/state/fnm_multishells']);
      expect(filesystem!['allowRead']).toEqual(['./.env.example']);
    });
  });

  // ---- AC-2, AC-3 --------------------------------------------------------------

  describe('permissions', () => {
    const rules = () => settings().permissions ?? {};
    const ENV_PATHS = [
      '.env',
      '.env.local',
      'apps/api/.env',
      '.env.production',
      '.env.development.local',
    ];

    it('AC-2: deny rules match every .env name for Read and Edit, at any depth', () => {
      const deny = rules().deny ?? [];
      expect(deny.length, 'deny rules').toBeGreaterThan(0);
      for (const tool of ['Read', 'Edit']) {
        for (const path of ENV_PATHS) {
          expect(ruleMatchesFile(deny, tool, path), `${tool}(${path})`).toBe(true);
        }
      }
    });

    it('AC-2: deny rules never match the example file', () => {
      const deny = rules().deny ?? [];
      expect(deny.length, 'deny rules').toBeGreaterThan(0);
      for (const tool of ['Read', 'Edit']) {
        for (const path of ['.env.example', 'apps/api/.env.example']) {
          expect(ruleMatchesFile(deny, tool, path), `${tool}(${path})`).toBe(false);
        }
      }
    });

    it('AC-2: deny rules cover gh pr merge and drizzle-kit push', () => {
      const deny = rules().deny ?? [];
      expect(ruleMatchesBash(deny, 'gh pr merge 5 --squash')).toBe(true);
      expect(ruleMatchesBash(deny, 'drizzle-kit push')).toBe(true);
      expect(ruleMatchesBash(deny, 'pnpm exec drizzle-kit push')).toBe(true);
    });

    it('AC-3: allow covers the routine read and check commands', () => {
      const allow = rules().allow ?? [];
      for (const command of [
        'pnpm check',
        'pnpm lint',
        'pnpm format',
        'pnpm typecheck',
        'pnpm test',
        'pnpm exec vitest run packages/harness/src/guardrails.test.ts',
        'git status',
        'git diff origin/main',
        'git log -5',
        'git show HEAD',
        'gh pr view 5',
        'gh pr checks 5',
        'gh pr diff 5',
        'gh run view 1',
        'gh run list',
      ]) {
        expect(ruleMatchesBash(allow, command), command).toBe(true);
      }
    });

    it('AC-3: allow grants no merge, push, destructive or file-edit command', () => {
      const allow = rules().allow ?? [];
      expect(ruleMatchesBash(allow, 'gh pr merge 5')).toBe(false);
      expect(ruleMatchesBash(allow, 'drizzle-kit push')).toBe(false);
      expect(ruleMatchesBash(allow, 'pnpm exec drizzle-kit push')).toBe(false);
      for (const path of ENV_PATHS) {
        for (const tool of ['Read', 'Edit']) {
          expect(ruleMatchesFile(allow, tool, path), `allow ${tool}(${path})`).toBe(false);
        }
      }
    });

    it('AC-3: ask covers edits to settings, hooks, agents, workflows and migrations', () => {
      const ask = rules().ask ?? [];
      for (const path of [
        '.claude/settings.json',
        '.claude/hooks/guard-env.ts',
        '.claude/agents/planner.md',
        '.github/workflows/ci.yml',
        'packages/db/migrations/0001_x.sql',
        'packages/db/migrations/meta/_journal.json',
      ]) {
        expect(ruleMatchesFile(ask, 'Edit', path), `ask Edit(${path})`).toBe(true);
      }
    });

    it('AC-3: bypass permissions mode is disabled', () => {
      expect(rules().disableBypassPermissionsMode).toBe('disable');
    });

    it('AC-3: the hooks registration is unchanged', () => {
      const hooks = settings()['hooks'] as Record<string, { matcher?: string }[]>;
      expect(Object.keys(hooks).sort()).toEqual(['PostToolUse', 'PreToolUse', 'Stop']);
      expect(hooks['PreToolUse']!.map((g) => g.matcher)).toEqual([
        'Read|Edit|Write|NotebookEdit|Grep|Bash',
        'Bash',
      ]);
    });
  });

  // ---- AC-4 --------------------------------------------------------------------

  describe('no production credentials', () => {
    // Patterns are assembled from fragments so this file does not match itself.
    const frag = (...parts: string[]) => parts.join('');
    const SHAPES: Record<string, RegExp> = {
      'GitHub fine-grained token': new RegExp(frag('github', '_pat_', '[A-Za-z0-9_]{22,}')),
      'GitHub token': new RegExp(frag('\\bgh[pos]', '_', '[A-Za-z0-9]{30,}')),
      'GitHub OAuth token': new RegExp(frag('\\bgho', '_', '[A-Za-z0-9]{30,}')),
      'Anthropic key': new RegExp(frag('sk', '-ant-', '[A-Za-z0-9_-]{20,}')),
      'AWS access key': new RegExp(frag('\\bAK', 'IA', '[0-9A-Z]{16}\\b')),
      'private key block': new RegExp(frag('-----BEGIN ', '(?:[A-Z]+ )?PRIVATE', ' KEY-----')),
    };
    const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', 'postgres', 'redis']);
    // Made-up hosts that tests and docs already use for URLs with a password. Any other
    // non-local host with a password fails the scan, in every file class.
    const MADE_UP_HOSTS = new Set([
      'db.example.com', // docs/specs/connected-tools.md, readonly-role.test.ts
      'staging.example.com', // admin.test.ts
      '10.0.0.5', // admin.test.ts, readonly-role.test.ts (private address)
      'SECRETDB', // env.test.ts (redaction check)
      'h', // redis.test.ts (option parsing)
      '[::1]', // admin.test.ts: the IPv6 loopback
    ]);
    const SERVICE_URL =
      /\b(?:postgres(?:ql)?|redis|rediss):\/\/(?:([^\s/@'"]*)@)?(\[[^\]\s]*\]|[^\s/:@'"?,)}[]+)/g;

    const trackedFiles = (): string[] =>
      execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8' })
        .split('\0')
        .filter((f) => f !== '' && existsSync(join(REPO_ROOT, f)));

    it('AC-4: no tracked file contains a credential shape', () => {
      const files = trackedFiles();
      expect(files.length).toBeGreaterThan(10);
      const hits: string[] = [];
      for (const file of files) {
        const buf = readFileSync(join(REPO_ROOT, file));
        if (buf.includes(0)) continue; // binary
        const text = buf.toString('utf8');
        for (const [name, re] of Object.entries(SHAPES)) {
          if (re.test(text)) hits.push(`${file}: ${name}`);
        }
        for (const m of text.matchAll(SERVICE_URL)) {
          const userinfo = m[1] ?? '';
          if (
            userinfo.includes(':') &&
            !LOCAL_HOSTS.has(m[2] ?? '') &&
            !MADE_UP_HOSTS.has(m[2] ?? '')
          ) {
            hits.push(`${file}: service URL with a password on host ${m[2]}`);
          }
        }
      }
      expect(hits).toEqual([]);
    });

    it('AC-4: workflows reference only GITHUB_TOKEN and CLAUDE_CODE_OAUTH_TOKEN', () => {
      const dir = join(REPO_ROOT, '.github/workflows');
      const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        const names = new Set(
          [...readFileSync(join(dir, file), 'utf8').matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map(
            (m) => m[1],
          ),
        );
        for (const name of names) {
          expect(['GITHUB_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'], `${file}: secrets.${name}`).toContain(
            name,
          );
        }
      }
    });

    it('AC-4: service URLs in the config files use local hosts only', () => {
      for (const file of [
        '.env.example',
        '.mcp.json',
        'docker-compose.yml',
        '.github/workflows/ci.yml',
      ]) {
        const text = read(file);
        for (const m of text.matchAll(SERVICE_URL)) {
          expect(LOCAL_HOSTS.has(m[2] ?? ''), `${file}: host ${m[2]}`).toBe(true);
        }
      }
      expect(read('.env.example')).toMatch(SERVICE_URL);
    });
  });

  // ---- AC-5 --------------------------------------------------------------------

  describe('iteration caps', () => {
    const CAPS: Record<string, string> = {
      planner: '40',
      'test-writer': '60',
      implementer: '80',
      reviewer: '50',
    };

    it('AC-5: every subagent has its maxTurns', () => {
      const dir = join(REPO_ROOT, '.claude/agents');
      const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
      expect(files.map((f) => f.replace(/\.md$/, '')).sort()).toEqual(Object.keys(CAPS).sort());
      for (const file of files) {
        const { frontmatter } = parseFrontmatter(file, readFileSync(join(dir, file), 'utf8'));
        expect(frontmatter['maxTurns'], file).toBe(CAPS[file.replace(/\.md$/, '')]);
      }
    });

    it('AC-5: pr-review.yml caps the reviewer at 30 turns', () => {
      const text = read('.github/workflows/pr-review.yml');
      const args = /claude_args:([\s\S]*)$/.exec(text)?.[1] ?? '';
      expect(args).toMatch(/--max-turns\s+30\b/);
    });

    it('AC-5: AGENTS.md has a Limits section listing every limit', () => {
      const section =
        /^## Limits\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(read('AGENTS.md'))?.[1] ?? '';
      expect(section, '## Limits section').not.toBe('');
      expect(section).toMatch(/maxTurns/);
      for (const [agent, turns] of Object.entries(CAPS)) {
        expect(section, agent).toMatch(new RegExp(`${agent}\\s+${turns}\\b`));
      }
      expect(section).toMatch(/--max-turns/);
      expect(section).toMatch(/\b30\b/);
      expect(section).toMatch(/review rounds/i);
      expect(section).toMatch(/CI fix rounds/i);
      expect(section).toMatch(/stop-check/);
      expect(section).toMatch(/timeout-minutes/);
    });
  });

  // ---- AC-6, AC-7 --------------------------------------------------------------

  describe('migration-review workflow', () => {
    const file = '.github/workflows/migration-review.yml';

    it('AC-6: runs on the five pull_request types with exactly contents: read and pull-requests: write', () => {
      expect(existsSync(join(REPO_ROOT, file)), file).toBe(true);
      const text = read(file);
      expect(text).toMatch(/^\s*pull_request:/m);
      for (const t of ['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled']) {
        expect(text, t).toMatch(new RegExp(`\\b${t}\\b`));
      }
      const match = /^(\s*)permissions:\s*\n((?:\1 {2}\S[^\n]*\n?)+)/m.exec(text);
      expect(match, 'permissions block').not.toBeNull();
      const entries = (match![2] ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      expect(entries.slice().sort()).toEqual(['contents: read', 'pull-requests: write']);
      expect(text).toMatch(/^ {2}migration-review:/m);
    });

    it("pr-loop AC-13: also runs on merge_group and reads the queued PR's labels from the API", () => {
      const text = read(file);
      expect(text).toMatch(/^ {2}merge_group:/m);
      expect(text).toContain('.github/scripts/merge-queue-pr.sh');
      expect(text).toContain('github.event.merge_group.base_sha');
      expect(text).toMatch(/gh api "repos\/\$REPO\/issues\/\$pr\/labels/);
      expect(text).toContain('refs/pull/$pr/head');
    });

    it('pr-loop AC-13: merge-queue-pr.sh prints the PR number of a queue ref and rejects others', () => {
      const script = join(REPO_ROOT, '.github/scripts/merge-queue-pr.sh');
      const sha = 'a'.repeat(64);
      const run = (ref: string) => spawnSync('bash', [script, ref], { encoding: 'utf8' });
      for (const [ref, pr] of [
        [`refs/heads/gh-readonly-queue/main/pr-40-${sha}`, '40'],
        [`refs/heads/gh-readonly-queue/main/pr-7-${'b'.repeat(40)}`, '7'],
        [`refs/heads/gh-readonly-queue/release/2026/pr-123-${sha}`, '123'],
      ] as const) {
        const res = run(ref);
        expect(res.status, ref).toBe(0);
        expect(res.stdout.trim(), ref).toBe(pr);
      }
      for (const ref of [
        '',
        'refs/heads/main',
        `refs/heads/feat/pr-40-${sha}`,
        `refs/heads/gh-readonly-queue/main/pr-x-${sha}`,
        `refs/heads/gh-readonly-queue/main/pr-40-${sha}; echo hi`,
      ]) {
        const res = run(ref);
        expect(res.status, ref).toBe(1);
        expect(res.stdout, ref).toBe('');
      }
    });

    it('AC-6: checks the migration-reviewed label and calls the script', () => {
      const text = read(file);
      expect(text).toContain('migration-reviewed');
      expect(text).toContain('.github/scripts/migration-review.sh');
      expect(text).toMatch(/labels/);
      expect(text).toMatch(/fetch-depth:\s*0/);
    });

    it('AC-13: a later step removes the label when the script step outputs void_label', () => {
      const text = read(file);
      const steps = text.split(/\n\s+- (?=\S)/).slice(1);
      const scriptAt = steps.findIndex((s) => s.includes('.github/scripts/migration-review.sh'));
      expect(scriptAt, 'script step').toBeGreaterThan(-1);
      const id = /^\s*id:\s*([\w-]+)\s*$/m.exec(steps[scriptAt]!)?.[1];
      expect(id, 'id on the script step').toBeDefined();
      const cond = new RegExp(`steps\\.${id}\\.outputs\\.void_label\\s*==\\s*'true'`);
      const later = steps.slice(scriptAt + 1).filter((s) => {
        const ifLine = /^\s*if:\s*(.*)$/m.exec(s)?.[1] ?? '';
        return cond.test(ifLine);
      });
      expect(later.length, 'a later step with if: steps.<id>.outputs.void_label == true').toBe(1);
      const step = later[0]!;
      expect(step).toMatch(/GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
      const runBody = /^\s*run:\s*([\s\S]*)$/m.exec(step)?.[1] ?? '';
      expect(runBody).toMatch(/gh api\s+(?:-X|--method)\s+DELETE/);
      expect(runBody).toMatch(/issues\/[^\n]*\/labels\/migration-reviewed/);
      expect(runBody, 'PR number and repo come from env vars').not.toContain('${{');
    });
  });

  describe('migration-review script', () => {
    const SCRIPT = join(REPO_ROOT, '.github/scripts/migration-review.sh');
    const MIGRATIONS = 'packages/db/migrations';
    const cleanEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
      // eslint-disable-next-line no-restricted-properties -- children inherit the parent env
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
      // In GitHub Actions these describe the real PR event, which the script reads.
      // Tests set them explicitly when they need an event.
      for (const key of ['GITHUB_EVENT_NAME', 'GITHUB_EVENT_PATH', 'GITHUB_OUTPUT'])
        delete env[key];
      return { ...env, ...extra };
    };
    const temps: string[] = [];
    afterEach(() => {
      for (const p of temps.splice(0)) rmSync(p, { recursive: true, force: true });
    });

    function git(cwd: string, ...args: string[]): string {
      const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv() });
      if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
      return res.stdout.trim();
    }

    function put(repo: string, rel: string, content: string) {
      mkdirSync(dirname(join(repo, rel)), { recursive: true });
      writeFileSync(join(repo, rel), content);
    }

    /** Temp repo with one base commit holding migration 0000; returns the repo and base sha. */
    function makeRepo() {
      const repo = mkdtempSync(join(tmpdir(), 'migration-review-'));
      temps.push(repo);
      git(repo, 'init', '-q');
      git(repo, 'config', 'user.name', 'Test');
      git(repo, 'config', 'user.email', 'test@example.com');
      git(repo, 'config', 'commit.gpgsign', 'false');
      put(repo, `${MIGRATIONS}/0000_x.sql`, 'CREATE TABLE a (id int);\n');
      put(repo, `${MIGRATIONS}/meta/0000_snapshot.json`, '{"id":"0"}\n');
      put(repo, `${MIGRATIONS}/meta/_journal.json`, '{"entries":[{"idx":0}]}\n');
      put(repo, 'README.md', 'base\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'base');
      return { repo, base: git(repo, 'rev-parse', 'HEAD') };
    }

    function commitAll(repo: string) {
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'head');
    }

    function run(repo: string, base: string, labels: string) {
      const res = spawnSync('bash', [SCRIPT], {
        cwd: repo,
        encoding: 'utf8',
        env: cleanEnv({ BASE: base, HEAD: 'HEAD', LABELS: labels }),
        timeout: 30_000,
      });
      return { status: res.status, output: `${res.stdout ?? ''}${res.stderr ?? ''}` };
    }

    const MESSAGE = 'Every migration needs human review';

    function runEvent(
      repo: string,
      base: string,
      labels: string,
      event: string,
      payload: Record<string, unknown>,
      extraEnv: Record<string, string> = {},
    ) {
      const payloadPath = join(repo, '..', `${basename(repo)}-event.json`);
      writeFileSync(payloadPath, JSON.stringify(payload));
      temps.push(payloadPath);
      const res = spawnSync('bash', [SCRIPT], {
        cwd: repo,
        encoding: 'utf8',
        env: cleanEnv({
          BASE: base,
          HEAD: 'HEAD',
          LABELS: labels,
          GITHUB_EVENT_NAME: event,
          GITHUB_EVENT_PATH: payloadPath,
          ...extraEnv,
        }),
        timeout: 30_000,
      });
      return { status: res.status, output: `${res.stdout ?? ''}${res.stderr ?? ''}` };
    }

    const NEW_SINCE_REVIEW = 'New migration changes since the last review';

    function addMigration(repo: string, n: number) {
      put(repo, `${MIGRATIONS}/000${n}_m.sql`, `SELECT ${n};\n`);
      put(
        repo,
        `${MIGRATIONS}/meta/_journal.json`,
        `{"entries":[${Array.from({ length: n + 1 }, (_, i) => `{"idx":${i}}`).join(',')}]}\n`,
      );
      commitAll(repo);
      return git(repo, 'rev-parse', 'HEAD');
    }

    it('AC-13: a synchronize push that adds a migration fails even with the label', () => {
      const { repo, base } = makeRepo();
      const before = addMigration(repo, 1);
      const after = addMigration(repo, 2);
      const outFile = join(repo, '..', `${basename(repo)}-output`);
      temps.push(outFile);
      writeFileSync(outFile, '');
      const res = runEvent(
        repo,
        base,
        'migration-reviewed',
        'pull_request',
        { action: 'synchronize', before, after },
        { GITHUB_OUTPUT: outFile },
      );
      expect(res.status).toBe(1);
      expect(res.output).toContain(NEW_SINCE_REVIEW);
      expect(readFileSync(outFile, 'utf8')).toContain('void_label=true');
    });

    it('AC-13: a synchronize push that touches no migration file keeps the label valid', () => {
      const { repo, base } = makeRepo();
      const before = addMigration(repo, 1);
      put(repo, 'README.md', 'changed\n');
      commitAll(repo);
      const after = git(repo, 'rev-parse', 'HEAD');
      const outFile = join(repo, '..', `${basename(repo)}-output`);
      temps.push(outFile);
      writeFileSync(outFile, '');
      const res = runEvent(
        repo,
        base,
        'migration-reviewed',
        'pull_request',
        { action: 'synchronize', before, after },
        { GITHUB_OUTPUT: outFile },
      );
      expect(res.status).toBe(0);
      expect(readFileSync(outFile, 'utf8')).not.toContain('void_label=true');
    });

    it('AC-13: a labeled event without migration-reviewed fails when the PR adds a migration', () => {
      const { repo, base } = makeRepo();
      const before = addMigration(repo, 1);
      const after = addMigration(repo, 2);
      const res = runEvent(repo, base, 'bug', 'pull_request', {
        action: 'labeled',
        before,
        after,
      });
      expect(res.status).toBe(1);
      expect(res.output).toContain(MESSAGE);
    });

    it('AC-13: without an event (local run) the label still counts', () => {
      const { repo, base } = makeRepo();
      addMigration(repo, 1);
      addMigration(repo, 2);
      expect(run(repo, base, 'migration-reviewed').status).toBe(0);
    });

    it('AC-7: the script is a file the workflow can call', () => {
      expect(existsSync(SCRIPT)).toBe(true);
    });

    it('AC-7: a head that adds no migration passes, with or without the label', () => {
      const { repo, base } = makeRepo();
      put(repo, 'README.md', 'changed\n');
      commitAll(repo);
      expect(run(repo, base, '').status).toBe(0);
      expect(run(repo, base, 'bug').status).toBe(0);
    });

    it('AC-7: a new migration without the label fails with the review message', () => {
      const { repo, base } = makeRepo();
      put(repo, `${MIGRATIONS}/0001_y.sql`, 'ALTER TABLE a ADD COLUMN b int;\n');
      commitAll(repo);
      const res = run(repo, base, 'bug');
      expect(res.status).toBe(1);
      expect(res.output).toContain(MESSAGE);
      expect(run(repo, base, '').status).toBe(1);
    });

    it('AC-7: a new migration with the label passes (comma or newline separated)', () => {
      const { repo, base } = makeRepo();
      put(repo, `${MIGRATIONS}/0001_y.sql`, 'ALTER TABLE a ADD COLUMN b int;\n');
      put(repo, `${MIGRATIONS}/meta/0001_snapshot.json`, '{"id":"1"}\n');
      put(repo, `${MIGRATIONS}/meta/_journal.json`, '{"entries":[{"idx":0},{"idx":1}]}\n');
      commitAll(repo);
      expect(run(repo, base, 'migration-reviewed').status).toBe(0);
      expect(run(repo, base, 'bug,migration-reviewed').status).toBe(0);
      expect(run(repo, base, 'bug\nmigration-reviewed').status).toBe(0);
    });

    it('AC-7: a label with a similar name does not count', () => {
      const { repo, base } = makeRepo();
      put(repo, `${MIGRATIONS}/0001_y.sql`, 'SELECT 1;\n');
      commitAll(repo);
      expect(run(repo, base, 'not-migration-reviewed').status).toBe(1);
    });

    it('AC-7: editing the base .sql file fails even with the label', () => {
      const { repo, base } = makeRepo();
      put(repo, `${MIGRATIONS}/0000_x.sql`, 'CREATE TABLE a (id bigint);\n');
      commitAll(repo);
      expect(run(repo, base, 'migration-reviewed').status).toBe(1);
    });

    it('AC-6: deleting, renaming or editing a base migration file fails even with the label', () => {
      for (const change of ['delete-sql', 'rename-sql', 'edit-snapshot', 'delete-snapshot']) {
        const { repo, base } = makeRepo();
        if (change === 'delete-sql') rmSync(join(repo, `${MIGRATIONS}/0000_x.sql`));
        if (change === 'rename-sql') {
          git(repo, 'mv', `${MIGRATIONS}/0000_x.sql`, `${MIGRATIONS}/0000_renamed.sql`);
        }
        if (change === 'edit-snapshot') {
          put(repo, `${MIGRATIONS}/meta/0000_snapshot.json`, '{"id":"changed"}\n');
        }
        if (change === 'delete-snapshot')
          rmSync(join(repo, `${MIGRATIONS}/meta/0000_snapshot.json`));
        commitAll(repo);
        const res = run(repo, base, 'migration-reviewed');
        expect(res.status, change).toBe(1);
      }
    });

    it('AC-7: only appending to _journal.json passes with the label and fails without it', () => {
      const { repo, base } = makeRepo();
      put(repo, `${MIGRATIONS}/meta/_journal.json`, '{"entries":[{"idx":0},{"idx":1}]}\n');
      commitAll(repo);
      expect(run(repo, base, 'migration-reviewed').status).toBe(0);
      expect(run(repo, base, '').status).toBe(1);
    });
  });

  // ---- AC-8 --------------------------------------------------------------------

  describe('guard-merge label rule', () => {
    function guardMerge(command: string) {
      const res = spawnSync('node', [join(REPO_ROOT, '.claude/hooks/guard-merge.ts')], {
        input: JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command },
          cwd: REPO_ROOT,
        }),
        encoding: 'utf8',
        // eslint-disable-next-line no-restricted-properties -- children inherit the parent env
        env: { ...process.env, CLAUDE_PROJECT_DIR: REPO_ROOT },
        cwd: REPO_ROOT,
        timeout: 30_000,
      });
      let decision: string | undefined;
      let reason: string | undefined;
      if ((res.stdout ?? '').trim()) {
        const out = JSON.parse(res.stdout) as {
          hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
        };
        decision = out.hookSpecificOutput?.permissionDecision;
        reason = out.hookSpecificOutput?.permissionDecisionReason;
      }
      return { status: res.status, decision, reason };
    }

    it.each([
      'gh pr edit 7 --add-label migration-reviewed',
      'gh pr edit 7 --add-label=bug,migration-reviewed',
      'gh label create migration-reviewed',
      "gh api -X POST repos/o/r/issues/7/labels -f 'labels[]=migration-reviewed'",
    ])('AC-8: denies %s', (command) => {
      const r = guardMerge(command);
      expect(r.status).toBe(0);
      expect(r.decision).toBe('deny');
    });

    it.each(['gh pr edit 7 --remove-label migration-reviewed', 'gh pr edit 7 --add-label bug'])(
      'AC-8: allows %s',
      (command) => {
        const r = guardMerge(command);
        expect(r.status).toBe(0);
        expect(r.decision).not.toBe('deny');
      },
    );

    it.each([
      'gh pr list -l migration-reviewed',
      'gh pr list --label migration-reviewed',
      'gh issue list -l migration-reviewed',
      'gh search prs --label migration-reviewed',
      'gh label list -S migration-reviewed',
      'gh label view migration-reviewed',
      'gh api repos/o/r/labels/migration-reviewed',
      'gh api repos/o/r/issues/7/labels',
    ])('AC-14: allows read-only %s', (command) => {
      const r = guardMerge(command);
      expect(r.status).toBe(0);
      expect(r.decision).not.toBe('deny');
    });

    it.each([
      'gh pr edit 7 --add-label migration-reviewed',
      'gh pr edit 7 --add-label=bug,migration-reviewed',
      'gh label create migration-reviewed',
      "gh api -X POST repos/o/r/issues/7/labels -f 'labels[]=migration-reviewed'",
      'gh pr create -l migration-reviewed',
      'gh issue create --label migration-reviewed',
      'gh pr new -l migration-reviewed',
      'gh issue new --label migration-reviewed',
      'gh issue edit 7 --add-label migration-reviewed',
      'gh label edit bug --name migration-reviewed',
      'gh label clone o/other',
      'gh api repos/o/r/issues/7/labels --input labels.json',
    ])('AC-14: denies %s', (command) => {
      const r = guardMerge(command);
      expect(r.status).toBe(0);
      expect(r.decision).toBe('deny');
    });

    it.each([
      'gh pr edit 7 --add-label migration-reviewed',
      'gh label create migration-reviewed',
      'gh label clone o/other',
      'gh api repos/o/r/issues/7/labels --input labels.json',
    ])('AC-15: the deny reason for %s names the human step', (command) => {
      const r = guardMerge(command);
      expect(r.decision).toBe('deny');
      expect(r.reason).toContain('migration-reviewed');
      expect(r.reason).toMatch(/human/i);
      expect(r.reason).toContain('SQL');
      expect(r.reason).toContain('AGENTS.md');
      expect(r.reason).toContain('Guardrails');
    });

    it.each([
      'gh pr merge 7',
      'gh pr review 7 --approve',
      'git push origin main',
      'git push --force',
    ])('AC-15: %s keeps the existing merge reason', (command) => {
      const r = guardMerge(command);
      expect(r.decision).toBe('deny');
      expect(r.reason).toContain('merging is a human step');
    });

    it.each([
      "gh api repos/o/r/issues/7/labels -F 'labels[]=@l.txt'",
      'gh api repos/o/r/issues/7/labels --field=labels[]=@l.txt',
      "gh api -X DELETE -X POST repos/o/r/issues/7/labels -f 'labels[]=migration-reviewed'",
      "gh api -X POST repos/o/r/issues/7/labels -f 'labels[]=migration-reviewed' -q --method=DELETE",
      "gh api -X POST repos/o/r/issues/7/labels -f 'labels[]=migration-reviewed' -t -XDELETE",
      "gh api repos/o/r/issues/7/labels -f 'labels[]=migration-reviewed' -f --method=DELETE",
    ])('AC-16: denies %s with the label reason', (command) => {
      const r = guardMerge(command);
      expect(r.status).toBe(0);
      expect(r.decision).toBe('deny');
      expect(r.reason).toContain('migration-reviewed');
    });

    it.each([
      'gh api -X POST -X DELETE repos/o/r/issues/7/labels/migration-reviewed',
      'gh api repos/o/r/labels -F per_page=100 -X GET',
    ])('AC-16: allows %s', (command) => {
      const r = guardMerge(command);
      expect(r.status).toBe(0);
      expect(r.decision).not.toBe('deny');
    });
  });

  // ---- AC-10 -------------------------------------------------------------------

  describe('sandbox packages and label docs', () => {
    it('AC-10: pr-review.yml turns the sandbox off for the CI reviewer only', () => {
      const text = read('.github/workflows/pr-review.yml');
      const claudeAt = text.search(/uses:\s*anthropics\/claude-code-action@/);
      expect(claudeAt).toBeGreaterThan(-1);
      // The action's `settings` input ranks below .claude/settings.json, so the
      // override must be a command-line --settings flag in claude_args.
      const step = text.slice(claudeAt);
      expect(step).not.toMatch(/^\s*settings:/m);
      const args = /claude_args:\s*>-\n((?:[ \t]+\S[^\n]*\n?)+)/.exec(step);
      expect(args, 'claude_args on the Claude step').not.toBeNull();
      const flag = /--settings\s+'([^'\n]*)'/.exec(args![1]!);
      expect(flag, 'a --settings flag in claude_args').not.toBeNull();
      expect(JSON.parse(flag![1]!)).toEqual({ sandbox: { enabled: false } });
      // Debug output must not ship: the repo is public.
      expect(text).not.toMatch(/show_full_output:\s*true/);
      // The project settings keep the sandbox on for local sessions.
      const local = JSON.parse(read('.claude/settings.json')) as { sandbox: { enabled: boolean } };
      expect(local.sandbox.enabled).toBe(true);
    });

    const humanAddsLabel = /human[^\n]*migration-reviewed|migration-reviewed[^\n]*human/i;

    it('AC-10: the add-migration skill says a human adds migration-reviewed', () => {
      const skill = loadSkills().find((s) => s.dir === 'add-migration');
      expect(skill, 'add-migration skill').toBeDefined();
      expect(skill!.frontmatter['name']).toBe('add-migration');
      expect(skill!.body).toMatch(humanAddsLabel);
    });

    it('AC-10: the PR template says a human adds migration-reviewed', () => {
      expect(read('.github/pull_request_template.md')).toMatch(humanAddsLabel);
    });
  });
});
