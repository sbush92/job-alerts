import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './agents.ts';
import { loadSkills } from './skills.ts';

const read = (rel: string): string => readFileSync(join(REPO_ROOT, rel), 'utf8');

// ---- shared checkers (same rules as skills AC-3) -----------------------------

interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
}

function readPackages(): { root: PackageJson; byName: Map<string, PackageJson> } {
  const readPkg = (dir: string): PackageJson | undefined => {
    const file = join(dir, 'package.json');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as PackageJson) : undefined;
  };
  const byName = new Map<string, PackageJson>();
  for (const group of ['packages', 'apps']) {
    const groupDir = join(REPO_ROOT, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir)) {
      const pkg = readPkg(join(groupDir, entry));
      if (pkg?.name) byName.set(pkg.name, pkg);
    }
  }
  return { root: readPkg(REPO_ROOT) ?? {}, byName };
}

const PNPM_BUILT_INS = new Set([
  'install',
  'i',
  'add',
  'remove',
  'update',
  'exec',
  'dlx',
  'store',
  'approve-builds',
]);

function badPnpmCommands(body: string): string[] {
  const { root, byName } = readPackages();
  const problems: string[] = [];
  for (const match of body.matchAll(/\bpnpm\s+([^\n`|;&)]*)/g)) {
    const command = `pnpm ${match[1] ?? ''}`.trim();
    const tokens = (match[1] ?? '').trim().split(/\s+/);
    let scripts = root.scripts;
    let rest = tokens;
    if (tokens[0] === '--filter' || tokens[0] === '-F') {
      const pkgName = tokens[1] ?? '';
      if (/[<…*]/.test(pkgName)) continue;
      const pkg = byName.get(pkgName);
      if (!pkg) {
        problems.push(`${command} (no workspace package named ${pkgName})`);
        continue;
      }
      scripts = pkg.scripts;
      rest = tokens.slice(2);
    }
    let name = rest[0] ?? '';
    if (name === 'run') name = rest[1] ?? '';
    if (!/^[a-z][\w:-]*$/.test(name)) continue;
    if (PNPM_BUILT_INS.has(name) && rest[0] !== 'run') continue;
    if (!scripts?.[name]) problems.push(`${command} (no "${name}" script)`);
  }
  return problems;
}

function missingPaths(body: string): string[] {
  const missing: string[] = [];
  for (const match of body.matchAll(/`([^`\s]+)`/g)) {
    const token = (match[1] ?? '').replace(/[.,;:]+$/, '');
    if (!token.includes('/')) continue;
    if (/[<>*…{}]/.test(token) || token.includes('://') || token.startsWith('@')) continue;
    if (token.startsWith('~') || token.startsWith('/') || token.startsWith('--')) continue;
    if (!existsSync(join(REPO_ROOT, token))) missing.push(token);
  }
  return missing;
}

/** Splits a workflow into its job blocks (two-space-indented keys under `jobs:`). */
function jobBlocks(yml: string): Map<string, string> {
  const jobs = new Map<string, string>();
  const start = yml.search(/^jobs:\s*$/m);
  if (start < 0) return jobs;
  const lines = yml.slice(start).split('\n').slice(1);
  let name: string | undefined;
  let buf: string[] = [];
  const flush = () => {
    if (name) jobs.set(name, buf.join('\n'));
  };
  for (const line of lines) {
    const key = /^ {2}([\w-]+):\s*$/.exec(line);
    if (key) {
      flush();
      name = key[1];
      buf = [];
    } else if (name) {
      buf.push(line);
    }
  }
  flush();
  return jobs;
}

// ---- guard-merge runner -------------------------------------------------------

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
  let reason = '';
  if ((res.stdout ?? '').trim()) {
    const out = JSON.parse(res.stdout) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
    };
    decision = out.hookSpecificOutput?.permissionDecision;
    reason = out.hookSpecificOutput?.permissionDecisionReason ?? '';
  }
  return { status: res.status, decision, reason };
}

const DENIED = [
  'gh pr merge 5 --squash',
  'gh pr merge --auto 5',
  'gh pr merge 5 --admin',
  'gh api -X PUT repos/sbush92/job-alerts/pulls/5/merge',
  'gh api repos/sbush92/job-alerts/merges -f base=main -f head=feat/x',
  `gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`,
  `gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {pullRequestId: "x"}) { clientMutationId } }'`,
  'gh pr review 5 --approve',
  'git push origin main',
  'git push origin HEAD:main',
  'git push origin feat/x:refs/heads/main',
  'git push -f origin feat/x',
  'git push --force origin feat/x',
  'git push --force-with-lease',
  'git push --mirror',
  'git push origin --delete main',
];

const ALLOWED = [
  'gh pr create --fill',
  'gh pr checks 5 --watch',
  'gh pr comment 5 --body x',
  'gh pr view 5',
  'gh pr diff 5',
  'git push -u origin feat/x',
  'git push',
];

const DENIED_AC10 = [
  'gh pr --repo sbush92/job-alerts merge 5',
  'git push --all',
  'git push origin --all',
  'if true; then gh pr merge 5 --squash; fi',
  'for b in x; do git push origin main; done',
  '{ gh pr merge 5; }',
  '! git push origin main',
  'timeout 60 gh pr merge 5',
  'nohup gh pr merge 5',
  'echo 5 | xargs gh pr merge',
];

const ALLOWED_AC10 = [
  'timeout 600 gh pr checks 5 --watch',
  'if true; then git push -u origin feat/x; fi',
  'git commit -m "feat: deny git push origin main"',
  "git commit -F - <<'EOF'\nfeat: x\n\nThis hook denies gh pr merge 5.\nEOF",
  'gh pr create --title x --body "| AC-5 | denies git push origin main |"',
  'grep -n "mergePullRequest" .claude/hooks/guard-merge.ts',
];

describe('pr-loop', () => {
  it('AC-1: the PR template has the required sections and a human-merges line', () => {
    const file = '.github/pull_request_template.md';
    expect(existsSync(join(REPO_ROOT, file))).toBe(true);
    const text = read(file);
    const headings = [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => (m[1] ?? '').toLowerCase());
    const has = (re: RegExp) => headings.some((h) => re.test(h));
    expect(has(/what changed|why/), 'what changed / why').toBe(true);
    expect(has(/spec/), 'spec').toBe(true);
    expect(has(/acceptance criteria/), 'acceptance criteria').toBe(true);
    expect(has(/commands/), 'commands run').toBe(true);
    expect(has(/migration/), 'migrations').toBe(true);
    expect(has(/risk/), 'risks').toBe(true);
    expect(text).toMatch(/\|[^\n]*AC[^\n]*\|[^\n]*test[^\n]*\|/i);
    expect(text).toMatch(/human merges/i);
  });

  it('AC-2: the open-pr skill loads and follows the loop', () => {
    const skill = loadSkills().find((s) => s.dir === 'open-pr');
    expect(skill, '.claude/skills/open-pr/SKILL.md').toBeDefined();
    const { frontmatter, body } = skill!;
    expect(frontmatter['name']).toBe('open-pr');
    expect(frontmatter['description']?.trim().length).toBeGreaterThan(0);
    expect(body).toContain('gh pr create');
    expect(body).toContain('gh pr checks');
    expect(body).toContain('--watch');
    expect(body).toContain('2 rounds');
    expect(body).toMatch(/human/i);
    expect(body).toMatch(/never[^\n]*merge/i);
    expect(body).toMatch(/never[^\n]*auto-merge/i);
    expect(body).toMatch(/never[^\n]*approve/i);
    expect(badPnpmCommands(body), 'bad pnpm command').toEqual([]);
    expect(missingPaths(body), 'missing path').toEqual([]);
  });

  describe('ci.yml', () => {
    const yml = () => read('.github/workflows/ci.yml');
    const jobs = () => jobBlocks(yml());

    it('merge queue: runs on merge_group so queued PRs get their required checks', () => {
      expect(yml()).toMatch(/^ {2}merge_group:/m);
    });

    it('AC-3: has check, e2e and integration jobs, each with a timeout', () => {
      const j = jobs();
      for (const name of ['check', 'e2e', 'integration']) {
        expect(j.has(name), `job ${name}`).toBe(true);
        expect(j.get(name), `job ${name}`).toMatch(/^\s{4}timeout-minutes:\s*\d+/m);
      }
      expect(j.get('check')).toContain('pnpm check');
    });

    it('AC-3: e2e installs Chromium and runs pnpm test:e2e', () => {
      const e2e = jobs().get('e2e') ?? '';
      expect(e2e).toContain('playwright install --with-deps chromium');
      expect(e2e).toContain('pnpm test:e2e');
    });

    it('AC-3: integration runs pnpm test:int with postgres:18 and redis:8 services', () => {
      const integration = jobs().get('integration') ?? '';
      expect(integration).toContain('pnpm test:int');
      expect(integration).toMatch(/^\s{4}services:/m);
      expect(integration).toMatch(/image:\s*postgres:18\b/);
      expect(integration).toMatch(/image:\s*redis:8\b/);
    });

    it('AC-3: integration DATABASE_URL and REDIS_URL equal the values in .env.example', () => {
      const integration = jobs().get('integration') ?? '';
      const example = new Map<string, string>();
      for (const line of read('.env.example').split('\n')) {
        const m = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
        if (m) example.set(m[1] ?? '', (m[2] ?? '').replace(/^(["'])(.*)\1$/, '$2'));
      }
      for (const key of ['DATABASE_URL', 'REDIS_URL']) {
        const raw = new RegExp(`^\\s{6}${key}:\\s*(.+?)\\s*$`, 'm').exec(integration)?.[1];
        expect(raw, `${key} in the integration job env`).toBeDefined();
        const actual = (raw ?? '').replace(/^(["'])(.*)\1$/, '$2');
        expect(example.has(key), `${key} in .env.example`).toBe(true);
        expect(actual === example.get(key), `${key} matches .env.example`).toBe(true);
      }
    });

    it('AC-3: every uses: is pinned to a version tag or commit', () => {
      const uses = [...yml().matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1] ?? '');
      expect(uses.length).toBeGreaterThan(0);
      for (const u of uses) expect(u, u).toMatch(/@(v\d+[\w.]*|[0-9a-f]{40})$/);
    });
  });

  describe('pr-review.yml', () => {
    const file = '.github/workflows/pr-review.yml';
    const yml = () => read(file);

    it('AC-4: runs on pull_request for opened, synchronize, ready_for_review and skips drafts', () => {
      const text = yml();
      expect(text).toMatch(/^\s*pull_request:/m);
      expect(text).toMatch(/types:[^\n]*\bopened\b[^\n]*|^\s*-\s*opened\b/m);
      for (const t of ['opened', 'synchronize', 'ready_for_review']) {
        expect(text, t).toMatch(new RegExp(`\\b${t}\\b`));
      }
      expect(text).toMatch(
        /^\s*if:.*(github\.event\.pull_request\.draft\s*==\s*false|!\s*github\.event\.pull_request\.draft)/m,
      );
    });

    it('AC-4: permissions are exactly contents: read and pull-requests: write', () => {
      const text = yml();
      expect(text).not.toMatch(/write-all/);
      const match = /^(\s*)permissions:\s*\n((?:\1 {2}\S[^\n]*\n?)+)/m.exec(text);
      expect(match, 'permissions block').not.toBeNull();
      const entries = (match![2] ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .sort();
      expect(entries).toEqual(['contents: read', 'pull-requests: write']);
    });

    it('AC-4: pins claude-code-action to a full commit SHA', () => {
      expect(yml()).toMatch(/uses:\s*anthropics\/claude-code-action@[0-9a-f]{40}\b/);
    });

    it('AC-4: the prompt comes from .claude/agents/reviewer.md', () => {
      expect(yml()).toContain('.claude/agents/reviewer.md');
    });

    it('AC-4: claude_args use the default permission mode and a comment-only allowlist', () => {
      const text = yml();
      expect(text).toContain('--permission-mode default');
      expect(text).toContain('--allowedTools');
      expect(text).toContain('Bash(gh pr comment:*)');
      const args =
        /--allowedTools([\s\S]*?)(?:\n\s*[\w_]+:|\n\s*-\s+name:|$)/.exec(text)?.[1] ?? '';
      expect(args).not.toMatch(/push|merge|approve|gh pr review|gh api|\bWrite\b|\bEdit\b/i);
    });

    it('AC-11: the job only runs for PRs from this repository', () => {
      const review = jobBlocks(yml()).get('review') ?? '';
      const ifLines = review.match(/^\s{4}if:[^\n]*(?:\n\s{6,}[^\n]*)*/m)?.[0] ?? '';
      expect(ifLines).toMatch(
        /github\.event\.pull_request\.head\.repo\.full_name\s*==\s*github\.repository/,
      );
      expect(ifLines).toMatch(/draft/);
    });

    it('AC-11: a step validates the Spec: path and the prompt uses its output', () => {
      const text = yml();
      const steps = text.split(/^\s{6}-\s/m).slice(1);
      const specStep = steps.find((s) => /docs.?specs.?\[a-z0-9-\]\+\\*\.md/.test(s));
      expect(specStep, 'step with the docs/specs/[a-z0-9-]+\\.md regex').toBeDefined();
      expect(specStep).toMatch(/run:/);
      expect(specStep).toMatch(/--json\s+body|\b\w*BODY\b/);
      const id = /^\s+id:\s*([\w-]+)/m.exec(specStep!)?.[1];
      expect(id, 'spec step id').toBeDefined();
      const prompt = /\n\s+prompt:([\s\S]*?)(?=\n\s{10}claude_args:|$)/.exec(text)?.[1] ?? '';
      expect(prompt).toContain(`steps.${id}.outputs.`);
    });

    it('AC-11: the PR body and title never reach the file', () => {
      const text = yml();
      expect(text).not.toMatch(/github\.event\.pull_request\.body/);
      expect(text).not.toMatch(/github\.event\.pull_request\.title/);
    });

    it('AC-11: --allowedTools does not include gh pr view', () => {
      const line = /--allowedTools[^\n]*/.exec(yml())?.[0] ?? '';
      expect(line).not.toBe('');
      expect(line).not.toMatch(/gh pr view/);
    });

    it('AC-12: setup-node with node-version-file .nvmrc runs before the Claude step', () => {
      const text = yml();
      const claudeAt = text.search(/uses:\s*anthropics\/claude-code-action@/);
      expect(claudeAt, 'claude-code-action step').toBeGreaterThan(-1);
      const steps = text.split(/^\s{6}-\s/m).slice(1);
      const setup = steps.find((s) =>
        /uses:\s*actions\/setup-node@(v\d+[\w.]*|[0-9a-f]{40})\b/.test(s),
      );
      expect(setup, 'actions/setup-node step').toBeDefined();
      expect(setup).toMatch(/node-version-file:\s*['"]?\.nvmrc['"]?\s*$/m);
      expect(text.indexOf(setup!)).toBeLessThan(claudeAt);
    });

    it('AC-12: a step after the Claude step fails the job when there is no bot comment', () => {
      const text = yml();
      const claudeAt = text.search(/uses:\s*anthropics\/claude-code-action@/);
      expect(claudeAt, 'claude-code-action step').toBeGreaterThan(-1);
      const steps = text.split(/^\s{6}-\s/m).slice(1);
      const check = steps.find(
        (s) =>
          text.indexOf(s) > claudeAt &&
          /run:/.test(s) &&
          s.includes('github-actions[bot]') &&
          /gh\s+(pr|api)\b|\/comments\b|\bcomments\b/.test(s) &&
          /\bexit\s+[1-9]/.test(s),
      );
      expect(
        check,
        'step after Claude that checks for a github-actions[bot] comment',
      ).toBeDefined();
      expect(check).not.toMatch(/continue-on-error:\s*true/);

      // Only comments created after this run started count (guardrails Decision 4).
      const startStep = steps.find(
        (s) => text.indexOf(s) < claudeAt && /^\s*id:\s*start\s*$/m.test(s),
      );
      expect(startStep, 'a step with id: start before the Claude step').toBeDefined();
      expect(startStep).toMatch(/run:/);
      expect(startStep).toContain('$GITHUB_OUTPUT');
      expect(check).toMatch(/env:[\s\S]*\$\{\{\s*steps\.start\.outputs\.\w+\s*\}\}/);
      expect(check).toContain('created_at');
    });

    it('AC-4: passes tokens by secret name only', () => {
      const text = yml();
      expect(text).toContain('github_token: ${{ secrets.GITHUB_TOKEN }}');
      expect(text).toContain('claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}');
      expect(text).not.toMatch(/sk-ant-[\w-]+|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w+/);
    });
  });

  describe('guard-merge', () => {
    it.each(DENIED)('AC-5: denies %s', (command) => {
      const r = guardMerge(command);
      expect(r.status).toBe(0);
      expect(r.decision).toBe('deny');
      expect(r.reason).toContain('human');
    });

    it.each(ALLOWED)('AC-5: allows %s', (command) => {
      const r = guardMerge(command);
      expect(r.status).toBe(0);
      expect(r.decision).not.toBe('deny');
    });

    it.each(DENIED_AC10)('AC-10: denies %s', (command) => {
      const r = guardMerge(command);
      expect(r.status).toBe(0);
      expect(r.decision).toBe('deny');
      expect(r.reason).toContain('human');
    });

    it.each(ALLOWED_AC10)('AC-10: allows quoted or heredoc mentions: %s', (command) => {
      const r = guardMerge(command);
      expect(r.status).toBe(0);
      expect(r.decision).not.toBe('deny');
    });

    it('AC-6: exits 2 on a payload that is not valid JSON', () => {
      const res = spawnSync('node', [join(REPO_ROOT, '.claude/hooks/guard-merge.ts')], {
        input: '{bad',
        encoding: 'utf8',
        // eslint-disable-next-line no-restricted-properties -- children inherit the parent env
        env: { ...process.env, CLAUDE_PROJECT_DIR: REPO_ROOT },
        cwd: REPO_ROOT,
        timeout: 30_000,
      });
      expect(res.status).toBe(2);
    });
  });

  it('AC-6: settings.json registers guard-merge on Bash through run.sh, fail-closed', () => {
    const settings = JSON.parse(read('.claude/settings.json')) as {
      hooks: Record<
        string,
        { matcher?: string; hooks: { command?: string; onFailure?: string }[] }[]
      >;
    };
    const groups = settings.hooks['PreToolUse'] ?? [];
    expect(groups).toHaveLength(2);
    expect(groups[0]!.hooks[0]!.command).toContain('guard-env.ts');
    const merge = groups[1]!;
    expect(merge.matcher).toBe('Bash');
    expect(merge.hooks).toHaveLength(1);
    expect(merge.hooks[0]!.command).toContain('.claude/hooks/run.sh');
    expect(merge.hooks[0]!.command).toContain('.claude/hooks/guard-merge.ts');
    expect(merge.hooks[0]!.onFailure).toBe('block');
  });

  it('AC-7: AGENTS.md Pull requests section describes the loop', () => {
    const agents = read('AGENTS.md');
    const section = /^## Pull requests\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(agents)?.[1] ?? '';
    expect(section).toContain('open-pr');
    expect(section).toMatch(/\bCI\b/);
    expect(section).toMatch(/reviewer/i);
    expect(section).toMatch(/human merges|a human[^\n]*merge/i);
    expect(section).toMatch(/never[^\n]*merge/i);
    expect(section).toMatch(/auto-merge/i);
    expect(section).toMatch(/approve/i);
  });

  it('AC-8: the suite starts no network or GitHub calls', () => {
    // Structural: this file only reads repo files and runs the local hook script.
    expect(readFileSync(new URL(import.meta.url), 'utf8')).not.toMatch(/\bfetch\(|gh\s+workflow/);
  });
});
