import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from './agents.ts';

const HOOKS_DIR = join(REPO_ROOT, '.claude', 'hooks');

/** Parent env without GIT_* (and the GitHub event variables): a hook or worktree exports GIT_DIR and friends, which would point the temp repos at the real one. */
function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  // eslint-disable-next-line no-restricted-properties -- children inherit the parent env
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  // Same as guardrails.test.ts: a CI run's GitHub event must not reach the hook scripts.
  for (const key of ['GITHUB_EVENT_NAME', 'GITHUB_EVENT_PATH', 'GITHUB_OUTPUT']) delete env[key];
  return { ...env, ...extra };
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runHook(
  script: string,
  payload: Record<string, unknown>,
  opts: { projectDir?: string; env?: Record<string, string> } = {},
): RunResult {
  const env = cleanEnv({ CLAUDE_PROJECT_DIR: opts.projectDir ?? REPO_ROOT });
  delete env.JOB_ALERTS_STOP_CHECK;
  Object.assign(env, opts.env);
  const res = spawnSync('node', [join(HOOKS_DIR, script)], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env,
    cwd: opts.projectDir ?? REPO_ROOT,
    timeout: 30_000,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** Cleanup registry: every temp path is removed after each test, pass or fail. */
const temps: string[] = [];
afterEach(() => {
  for (const path of temps.splice(0)) rmSync(path, { recursive: true, force: true });
});
function track<T extends string>(path: T): T {
  temps.push(path);
  return path;
}
const uid = () => `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

const gitStatus = () =>
  spawnSync('git', ['status', '--porcelain'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: cleanEnv(),
  }).stdout;

/** Throwaway project under os.tmpdir(): the suite writes nothing inside the repository. */
let PROJECT = '';
let repoStatusBefore = '';

beforeAll(() => {
  repoStatusBefore = gitStatus();
  PROJECT = mkdtempSync(join(tmpdir(), 'hooks-project-'));
  for (const name of ['.prettierrc.json', '.prettierignore', '.nvmrc', 'tsconfig.base.json']) {
    copyFileSync(join(REPO_ROOT, name), join(PROJECT, name));
  }
  mkdirSync(join(PROJECT, 'packages/demo/src'), { recursive: true });
  mkdirSync(join(PROJECT, 'packages/db/migrations'), { recursive: true });
  writeFileSync(
    join(PROJECT, 'packages/demo/tsconfig.json'),
    JSON.stringify({
      extends: '../../tsconfig.base.json',
      compilerOptions: { types: [] },
      include: ['src'],
    }),
  );
  writeFileSync(
    join(PROJECT, 'packages/demo/package.json'),
    JSON.stringify({ name: 'demo', private: true, type: 'module' }),
  );
  symlinkSync(join(REPO_ROOT, 'node_modules'), join(PROJECT, 'node_modules'));
  symlinkSync(join(REPO_ROOT, '.claude'), join(PROJECT, '.claude'));
  const git = spawnSync('git', ['init', '-q'], {
    cwd: PROJECT,
    encoding: 'utf8',
    env: cleanEnv(),
  });
  if (git.status !== 0) throw new Error(`git init failed: ${git.stderr}`);
});

afterAll(() => {
  if (PROJECT) rmSync(PROJECT, { recursive: true, force: true });
});

/** True when fnm is installed (same detection as AC-10). */
function findFnm(): { home: string; fnmDir: string | undefined; installed: boolean } {
  // eslint-disable-next-line no-restricted-properties -- the test controls the child env
  const { HOME = '', FNM_DIR } = process.env;
  const installed = [FNM_DIR, join(HOME, '.local/share/fnm'), join(HOME, '.fnm')].some(
    (dir) => dir !== undefined && existsSync(join(dir, 'fnm')),
  );
  return { home: HOME, fnmDir: FNM_DIR, installed };
}

// ---- guard-env -------------------------------------------------------------

function guard(tool_name: string, tool_input: Record<string, unknown>) {
  const res = runHook('guard-env.ts', {
    hook_event_name: 'PreToolUse',
    tool_name,
    tool_input,
    cwd: REPO_ROOT,
  });
  let decision: string | undefined;
  let reason = '';
  if (res.stdout.trim()) {
    const out = JSON.parse(res.stdout) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
    };
    decision = out.hookSpecificOutput?.permissionDecision;
    reason = out.hookSpecificOutput?.permissionDecisionReason ?? '';
  }
  return { ...res, decision, reason };
}

function expectDenied(r: ReturnType<typeof guard>) {
  expect(r.status).toBe(0);
  expect(r.decision).toBe('deny');
  expect(r.reason).toContain('.env');
}

function expectAllowed(r: ReturnType<typeof guard>) {
  expect(r.status).toBe(0);
  expect(r.decision).not.toBe('deny');
}

interface HookHandler {
  type?: string;
  command?: string;
  onFailure?: string;
}
interface HookGroup {
  matcher?: string;
  hooks?: HookHandler[];
}

describe('hooks', () => {
  it('AC-1: settings.json registers exactly the three events, with existing scripts and a fail-closed guard', () => {
    const file = join(REPO_ROOT, '.claude', 'settings.json');
    expect(existsSync(file)).toBe(true);
    const settings = JSON.parse(readFileSync(file, 'utf8')) as {
      hooks?: Record<string, HookGroup[]>;
    };
    const hooks = settings.hooks ?? {};
    expect(Object.keys(hooks).sort()).toEqual(['PostToolUse', 'PreToolUse', 'Stop']);

    const expected: Record<string, { matcher?: string; script: string }> = {
      PreToolUse: { matcher: 'Read|Edit|Write|NotebookEdit|Grep|Bash', script: 'guard-env.ts' },
      PostToolUse: { matcher: 'Edit|Write', script: 'after-edit.ts' },
      Stop: { script: 'stop-check.ts' },
    };
    for (const [event, want] of Object.entries(expected)) {
      const groups = hooks[event] ?? [];
      expect(groups, event).toHaveLength(event === 'PreToolUse' ? 2 : 1);
      const group = groups[0]!;
      if (want.matcher !== undefined) expect(group.matcher, event).toBe(want.matcher);
      expect(group.hooks, event).toHaveLength(1);
      const handler = group.hooks![0]!;
      expect(handler.command, event).toContain('$CLAUDE_PROJECT_DIR');
      expect(handler.command, event).toContain(`.claude/hooks/${want.script}`);
      expect(existsSync(join(HOOKS_DIR, want.script)), want.script).toBe(true);
    }
    expect(hooks.PreToolUse![0]!.hooks![0]!.onFailure).toBe('block');
    const merge = hooks.PreToolUse![1]!;
    expect(merge.matcher).toBe('Bash');
    expect(merge.hooks).toHaveLength(1);
    expect(merge.hooks![0]!.command).toContain('.claude/hooks/run.sh');
    expect(merge.hooks![0]!.command).toContain('.claude/hooks/guard-merge.ts');
    expect(merge.hooks![0]!.onFailure).toBe('block');
    expect(existsSync(join(HOOKS_DIR, 'guard-merge.ts'))).toBe(true);
    expect(hooks.Stop![0]!.matcher).toBeUndefined();
  });

  it('AC-10: each registered command runs from a bare /bin/sh without the user profile', () => {
    // Claude Code runs hook commands in /bin/sh without the user's profile, so a
    // Node installed by fnm is not on PATH. Without fnm (CI), Node's own dir stays.
    const settings = JSON.parse(
      readFileSync(join(REPO_ROOT, '.claude', 'settings.json'), 'utf8'),
    ) as {
      hooks: Record<string, HookGroup[]>;
    };
    const command = (event: string) => settings.hooks[event]![0]!.hooks![0]!.command!;
    // eslint-disable-next-line no-restricted-properties -- the test controls the child env
    const { HOME = '', FNM_DIR } = process.env;
    const fnm = [FNM_DIR, join(HOME, '.local/share/fnm'), join(HOME, '.fnm')].some(
      (dir) => dir !== undefined && existsSync(join(dir, 'fnm')),
    );
    const PATH = fnm ? '/usr/bin:/bin' : `${dirname(process.execPath)}:/usr/bin:/bin`;
    const run = (event: string, payload: object, env: Record<string, string> = {}) =>
      spawnSync('/bin/sh', ['-c', command(event)], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        cwd: PROJECT,
        timeout: 60_000,
        env: { HOME, PATH, CLAUDE_PROJECT_DIR: PROJECT, ...(FNM_DIR ? { FNM_DIR } : {}), ...env },
      });

    const denied = run('PreToolUse', { tool_name: 'Read', tool_input: { file_path: '.env' } });
    expect(denied.stderr).toBe('');
    expect(denied.status).toBe(0);
    expect(denied.stdout).toContain('"permissionDecision":"deny"');
    const allowed = run('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git status' } });
    expect([allowed.status, allowed.stdout]).toEqual([0, '']);

    const dir = join(PROJECT, `ac10-${uid()}`);
    mkdirSync(dir);
    const md = join(dir, 'note.md');
    writeFileSync(md, '#   Title\n\n\n\ntext\n');
    const edited = run('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: md } });
    expect([edited.status, edited.stderr]).toEqual([0, '']);
    expect(readFileSync(md, 'utf8')).toBe('# Title\n\ntext\n');

    // The check command writes a marker outside the repo, proving stop-check ran it.
    const markerDir = track(mkdtempSync(join(tmpdir(), 'hooks-ac10-marker-')));
    const marker = join(markerDir, 'ran');
    const script = join(markerDir, 'check.mjs');
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'x');\n`,
    );
    writeFileSync(join(PROJECT, `dirty-${uid()}.txt`), 'uncommitted\n');
    const stop = run(
      'Stop',
      { stop_hook_active: false },
      { JOB_ALERTS_STOP_CHECK: `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}` },
    );
    expect([stop.status, stop.stderr]).toEqual([0, '']);
    expect(existsSync(marker)).toBe(true);
  });

  it.each(['Read', 'Edit', 'Write'])('AC-2: denies %s of .env files', (tool) => {
    for (const file_path of ['.env', 'apps/worker/.env.local', '.env.production']) {
      expectDenied(guard(tool, { file_path }));
    }
  });

  it('AC-2: denies NotebookEdit of .env files', () => {
    for (const notebook_path of ['.env', 'apps/worker/.env.local', '.env.production']) {
      expectDenied(guard('NotebookEdit', { notebook_path }));
    }
  });

  it.each(['Read', 'Edit', 'Write'])('AC-2: allows %s of .env.example and src/env.ts', (tool) => {
    for (const file_path of ['.env.example', 'src/env.ts']) {
      expectAllowed(guard(tool, { file_path }));
    }
  });

  it('AC-3: denies Bash commands that name a .env file', () => {
    for (const command of [
      'cat .env',
      'echo X >> .env',
      'cp .env.example .env',
      'sed -i s/a/b/ apps/worker/.env.local',
      'grep KEY .env.production',
    ]) {
      const r = guard('Bash', { command });
      expectDenied(r);
    }
  });

  it('AC-3: allows safe Bash commands and the --env-file flags', () => {
    for (const command of [
      'cat .env.example',
      'node --env-file-if-exists=../../.env src/main.ts',
      'pnpm dev',
      'git status',
    ]) {
      expectAllowed(guard('Bash', { command }));
    }
  });

  it('AC-11: denies a Grep whose path is a .env file', () => {
    for (const path of ['.env', 'apps/worker/.env.local']) {
      expectDenied(guard('Grep', { pattern: 'KEY', path }));
    }
  });

  it('AC-11: denies a Grep whose glob could match a .env file', () => {
    for (const glob of ['.env*', '**/.env.*']) {
      expectDenied(guard('Grep', { pattern: 'KEY', glob }));
    }
  });

  it('AC-11: allows a Grep over apps with a *.ts glob, and of .env.example', () => {
    expectAllowed(guard('Grep', { pattern: 'KEY', path: 'apps', glob: '*.ts' }));
    expectAllowed(guard('Grep', { pattern: 'KEY', path: '.env.example' }));
  });

  it('AC-12: denies Bash commands with a shell glob that could match a .env file', () => {
    for (const command of [
      'cat .env*',
      'cat .en?',
      'head .e*',
      'cat apps/worker/.env.*',
      'cat .[e]nv',
    ]) {
      expectDenied(guard('Bash', { command }));
    }
  });

  it('AC-12: allows Bash commands with unrelated globs', () => {
    for (const command of ['ls *.ts', 'cat docs/*.md']) {
      expectAllowed(guard('Bash', { command }));
    }
  });

  it('guardrails AC-9: allows dot-leading words that cannot match a .env file name', () => {
    for (const command of [
      "jq '.jobs[0].steps[]' f.json",
      "gh run view 1 --json jobs --jq '.jobs[]'",
      "gh pr list --template '{{.number}}'",
    ]) {
      expectAllowed(guard('Bash', { command }));
    }
  });

  it('guardrails AC-9: still denies dot-leading globs that can match a .env file name', () => {
    for (const command of ['cat .e*', 'cat .[e]nv', 'cat {.env,x}', 'cat .*']) {
      expectDenied(guard('Bash', { command }));
    }
  });

  it('AC-15: denies Bash words that start with a dot and could glob to a .env file name', () => {
    for (const command of [
      'cat .*.development',
      'cat .en?.test',
      'cat .e*.staging',
      "cat .e''nv",
      'cat .e""nv',
      'cat .\\env',
      'cat .en{v,}',
    ]) {
      expectDenied(guard('Bash', { command }));
    }
  });

  it('AC-15: allows Bash commands without a dot-file glob that can match a .env file name', () => {
    for (const command of [
      'ls *.ts',
      'cat docs/*.md',
      'ls .claude/*',
      'cat .env.example',
      'git status',
    ]) {
      expectAllowed(guard('Bash', { command }));
    }
  });

  it('AC-19: denies Bash brace expansion with a .env file as an option', () => {
    for (const command of ['cat {.env,x}', 'cat {x,.env}', 'cat apps/worker/{.env.local,}']) {
      expectDenied(guard('Bash', { command }));
    }
  });

  it('AC-19: allows brace expansion without a .env option', () => {
    for (const command of ['cat {a,b}.ts', 'ls src/{api,web}']) {
      expectAllowed(guard('Bash', { command }));
    }
  });

  it('AC-16: denies a Grep glob that could match a .env file', () => {
    for (const glob of ['*.local', '*env*', '.*', '**/*.production', '*.development']) {
      expectDenied(guard('Grep', { pattern: 'KEY', glob }));
    }
  });

  it('AC-16: allows Grep globs that cannot match a .env file', () => {
    for (const glob of ['*.ts', '**/*.md', 'src/**']) {
      expectAllowed(guard('Grep', { pattern: 'KEY', glob }));
    }
  });

  it('AC-17: guard-env exits 2 on a payload that is not valid JSON', () => {
    const res = spawnSync('node', [join(HOOKS_DIR, 'guard-env.ts')], {
      input: '{bad',
      encoding: 'utf8',
      env: cleanEnv({ CLAUDE_PROJECT_DIR: REPO_ROOT }),
      cwd: REPO_ROOT,
      timeout: 30_000,
    });
    expect(res.status).toBe(2);
  });

  it.skipIf(existsSync('/usr/bin/node') || existsSync('/bin/node'))(
    'AC-17: run.sh exits 2 when no usable Node exists',
    () => {
      const home = track(mkdtempSync(join(tmpdir(), 'hooks-empty-home-')));
      const res = spawnSync(
        '/bin/sh',
        [join(HOOKS_DIR, 'run.sh'), join(HOOKS_DIR, 'guard-env.ts')],
        {
          input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: '.env' } }),
          encoding: 'utf8',
          cwd: REPO_ROOT,
          timeout: 30_000,
          env: { PATH: '/usr/bin:/bin', HOME: home, CLAUDE_PROJECT_DIR: REPO_ROOT },
        },
      );
      expect(res.status).toBe(2);
    },
  );

  it.skipIf(!findFnm().installed)(
    'AC-13: the launcher uses fnm Node when the Node on PATH has the wrong major version',
    () => {
      const settings = JSON.parse(
        readFileSync(join(REPO_ROOT, '.claude', 'settings.json'), 'utf8'),
      ) as { hooks: Record<string, HookGroup[]> };
      const command = settings.hooks.PreToolUse![0]!.hooks![0]!.command!;
      const fake = track(mkdtempSync(join(tmpdir(), 'hooks-fake-node-')));
      const fakeNode = join(fake, 'node');
      writeFileSync(
        fakeNode,
        '#!/bin/sh\ncase "$1" in -v|--version) echo v18.0.0; exit 0;; esac\nexit 1\n',
      );
      chmodSync(fakeNode, 0o755);

      const { home, fnmDir } = findFnm();
      const res = spawnSync('/bin/sh', ['-c', command], {
        input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: '.env' } }),
        encoding: 'utf8',
        cwd: REPO_ROOT,
        timeout: 60_000,
        env: {
          HOME: home,
          PATH: `${fake}:/usr/bin:/bin`,
          CLAUDE_PROJECT_DIR: REPO_ROOT,
          ...(fnmDir ? { FNM_DIR: fnmDir } : {}),
        },
      });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('"permissionDecision":"deny"');
    },
  );

  // ---- after-edit ----------------------------------------------------------

  function afterEdit(file: string) {
    return runHook(
      'after-edit.ts',
      {
        hook_event_name: 'PostToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: file },
        cwd: PROJECT,
      },
      { projectDir: PROJECT },
    );
  }

  it('AC-4: formats a badly formatted .ts file and exits 0', () => {
    const file = track(join(PROJECT, 'packages/demo/src', `zz-hooks-fmt-${uid()}.ts`));
    writeFileSync(file, 'export const   a  =  "x" ;\n');
    const r = afterEdit(file);
    expect(r.status).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe("export const a = 'x';\n");
  });

  it('AC-4: formats a badly formatted .md file and exits 0', () => {
    const dir = track(join(PROJECT, `case-${uid()}`));
    mkdirSync(dir);
    const file = join(dir, 'note.md');
    writeFileSync(file, '#   Title\n\n*   one\n*   two\n');
    const r = afterEdit(file);
    expect(r.status).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe('# Title\n\n- one\n- two\n');
  });

  it('AC-4: leaves a Prettier-ignored file unchanged and exits 0', () => {
    const file = track(join(PROJECT, 'packages/db/migrations', `zz-hooks-${uid()}.md`));
    const content = '#   Ignored\n\n*   item\n';
    writeFileSync(file, content);
    const r = afterEdit(file);
    expect(r.status).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  it('AC-4: leaves a file Prettier cannot parse unchanged and exits 0', () => {
    const dir = track(join(PROJECT, `case-${uid()}`));
    mkdirSync(dir);
    const file = join(dir, 'broken.json');
    const content = '{ "a": ,, [ \n';
    writeFileSync(file, content);
    const r = afterEdit(file);
    expect(r.status).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  it('AC-5: exits 2 naming file, line and TS code for a type error', () => {
    const name = `zz-hooks-type-${uid()}.ts`;
    const file = track(join(PROJECT, 'packages/demo/src', name));
    writeFileSync(file, "export const ok = 1;\nexport const n: number = 'x';\n");
    const r = afterEdit(file);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(name);
    expect(r.stderr).toMatch(/:2\b/);
    expect(r.stderr).toContain('TS2322');
  });

  it('AC-5: exits 0 with no stderr for a clean .ts file', () => {
    const file = track(join(PROJECT, 'packages/demo/src', `zz-hooks-ok-${uid()}.ts`));
    writeFileSync(file, 'export const ok = 1;\n');
    const r = afterEdit(file);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
  });

  it('AC-5: exits 0 with no stderr for a non-TS file', () => {
    const dir = track(join(PROJECT, `case-${uid()}`));
    mkdirSync(dir);
    const file = join(dir, 'note.md');
    writeFileSync(file, '# Title\n');
    const r = afterEdit(file);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
  });

  it('AC-14: leaves a file outside CLAUDE_PROJECT_DIR unchanged, exits 0 with no output', () => {
    const dir = track(mkdtempSync(join(tmpdir(), 'hooks-outside-')));
    const file = join(dir, 'outside.ts');
    const content = 'export const   a  =  "x" ;\n';
    writeFileSync(file, content);
    const r = afterEdit(file);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    expect(readFileSync(file, 'utf8')).toBe(content);
  });

  // ---- stop-check ----------------------------------------------------------

  function tempRepo(dirty: boolean): string {
    const dir = track(mkdtempSync(join(tmpdir(), 'hooks-stop-repo-')));
    const git = spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
    expect(git.status).toBe(0);
    if (dirty) writeFileSync(join(dir, 'change.txt'), 'uncommitted\n');
    return dir;
  }

  /** Writes a check script outside the repo; returns its command and marker path. */
  function checkCommand(opts: { exit: number; output?: string }) {
    const dir = track(mkdtempSync(join(tmpdir(), 'hooks-stop-cmd-')));
    const marker = join(dir, 'ran');
    const script = join(dir, 'check.mjs');
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, 'x');
${opts.output ? `console.error(${JSON.stringify(opts.output)}); console.log(${JSON.stringify(opts.output)});` : ''}
process.exit(${opts.exit});
`,
    );
    return { command: `node ${JSON.stringify(script)}`, marker };
  }

  function stopCheck(repo: string, command: string, stopHookActive: boolean) {
    return runHook(
      'stop-check.ts',
      { hook_event_name: 'Stop', stop_hook_active: stopHookActive, cwd: repo },
      { projectDir: repo, env: { JOB_ALERTS_STOP_CHECK: command } },
    );
  }

  it('AC-6: exits 0 without running the check on a clean tree', () => {
    const repo = tempRepo(false);
    const { command, marker } = checkCommand({ exit: 1, output: 'SHOULD-NOT-RUN' });
    const r = stopCheck(repo, command, false);
    expect(r.status).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it('AC-7: blocks with exit 2 and the output tail on stderr when the check fails', () => {
    const repo = tempRepo(true);
    const { command, marker } = checkCommand({ exit: 1, output: 'CHECK-FAILED-MARKER' });
    const r = stopCheck(repo, command, false);
    expect(existsSync(marker)).toBe(true);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('CHECK-FAILED-MARKER');
  });

  it('AC-7: allows the stop with a systemMessage when stop_hook_active and still failing', () => {
    const repo = tempRepo(true);
    const { command } = checkCommand({ exit: 1, output: 'CHECK-FAILED-MARKER' });
    const r = stopCheck(repo, command, true);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout) as { systemMessage?: string };
    expect(out.systemMessage).toMatch(/fail/i);
  });

  it('AC-7: exits 0 when the check passes', () => {
    const repo = tempRepo(true);
    const { command, marker } = checkCommand({ exit: 0, output: 'all good' });
    const r = stopCheck(repo, command, false);
    expect(existsSync(marker)).toBe(true);
    expect(r.status).toBe(0);
  });

  it('AC-18: the suite creates no files inside the repository', () => {
    expect(gitStatus()).toBe(repoStatusBefore);
  });
});
