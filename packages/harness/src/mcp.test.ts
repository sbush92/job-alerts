import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './agents.ts';

interface Server {
  type?: string;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

const read = (file: string): string => readFileSync(join(REPO_ROOT, file), 'utf8');
const loadMcp = (): { mcpServers: Record<string, Server> } => JSON.parse(read('.mcp.json'));
const server = (name: string): Server => {
  const s = loadMcp().mcpServers[name];
  expect(s, `server ${name}`).toBeDefined();
  return s!;
};

const strings = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object')
    Object.entries(value).forEach(([k, v]) => {
      out.push(k);
      strings(v, out);
    });
  return out;
};

const PG_DEFAULT = 'postgresql://job_alerts_readonly:job_alerts_readonly@postgres:5432/job_alerts';
const TOOLSETS = ['actions', 'issues', 'pull_requests', 'repos'];
const FIXED_VALUES = new Set(['true', 'issues,pull_requests,actions,repos']);
const VAR_REF = /\$\{[A-Z_][A-Z0-9_]*(?::-([^}]*))?\}/g;

const pgDefault = (): string => {
  const uri = server('postgres').env?.DATABASE_URI ?? '';
  const match = /^\$\{MCP_DATABASE_URI:-(.*)\}$/.exec(uri);
  expect(match, 'DATABASE_URI is ${MCP_DATABASE_URI:-default}').not.toBeNull();
  return match![1]!;
};

describe('connected-tools', () => {
  it('AC-1: .mcp.json parses and has exactly github, postgres and playwright', () => {
    const { mcpServers } = loadMcp();
    expect(Object.keys(mcpServers).sort()).toEqual(['github', 'playwright', 'postgres']);
    for (const s of Object.values(mcpServers)) {
      expect(s.type === 'http' ? s.url : s.command).toBeTruthy();
    }
  });

  it('AC-2: header and variable values are references or fixed non-secret values', () => {
    const values: string[] = [];
    for (const s of Object.values(loadMcp().mcpServers)) {
      values.push(...Object.values(s.headers ?? {}), ...Object.values(s.env ?? {}));
    }
    expect(values.length).toBeGreaterThan(0);
    for (const v of values) {
      if (FIXED_VALUES.has(v)) continue;
      expect(v, v).toMatch(VAR_REF);
      const stripped = v.replace(VAR_REF, (_m, def: string | undefined) => {
        if (def !== undefined) expect(def, 'default').toBe(PG_DEFAULT);
        return '';
      });
      expect(stripped.replace(/^Bearer\s*/, '')).toBe('');
    }
  });

  it('AC-2: no string matches a token pattern', () => {
    const all = strings(loadMcp()).map((s) => s.replace(/@sha256:[a-f0-9]{64}/g, ''));
    expect(all.length).toBeGreaterThan(0);
    for (const s of all) {
      expect(s, s).not.toMatch(/ghp_|gho_|github_pat_|sntrys_|sk-/);
      expect(s, s).not.toMatch(/[A-Za-z0-9+/=_-]{32,}/);
    }
  });

  it('AC-3: github is a read-only remote server authorised from GITHUB_MCP_TOKEN', () => {
    const s = server('github');
    expect(s.type).toBe('http');
    expect(s.url).toBe('https://api.githubcopilot.com/mcp/');
    expect(s.headers?.['X-MCP-Readonly']).toBe('true');
    expect(s.headers?.['X-MCP-Toolsets']?.split(',').sort()).toEqual(TOOLSETS);
    expect(s.headers?.Authorization).toBe('Bearer ${GITHUB_MCP_TOKEN}');
  });

  it('AC-4: postgres pins its image, is restricted and uses the Compose network', () => {
    const s = server('postgres');
    const args = s.args ?? [];
    expect(s.command).toBe('docker');
    for (const a of [
      'run',
      '-i',
      '--rm',
      '--network',
      'job-alerts_default',
      '-e',
      'DATABASE_URI',
    ]) {
      expect(args).toContain(a);
    }
    expect(args[args.indexOf('--network') + 1]).toBe('job-alerts_default');
    const image = args.find((a) => a.startsWith('crystaldba/postgres-mcp:'));
    // Decision 2: pinned by a version tag and a digest.
    expect(image).toMatch(/^crystaldba\/postgres-mcp:\d+\.\d+\.\d+@sha256:[a-f0-9]{64}$/);
    expect(image!.split('@')[0]).not.toMatch(/:latest$/);
    expect(args).toContain('--access-mode=restricted');
    expect(s.env?.DATABASE_URI).toMatch(/^\$\{MCP_DATABASE_URI:-.+\}$/);
  });

  it('AC-4: playwright pins its version, is headless and isolated, and allows local origins only', () => {
    const s = server('playwright');
    const args = s.args ?? [];
    expect(s.command).toBe('npx');
    expect(args).toContain('-y');
    expect(args.some((a) => /^@playwright\/mcp@\d+\.\d+\.\d+(-[\w.]+)?$/.test(a))).toBe(true);
    expect(args).toContain('--headless');
    // Decision 3: Playwright's own Chromium, not a system Chrome install.
    expect(args[args.indexOf('--browser') + 1]).toBe('chromium');
    expect(args).toContain('--isolated');
    const i = args.indexOf('--allowed-origins');
    expect(i).toBeGreaterThanOrEqual(0);
    const origins = args[i + 1]!.split(';').filter(Boolean);
    expect(origins.length).toBeGreaterThan(0);
    for (const o of origins) {
      // A wildcard (host or port) becomes a placeholder so the origin parses as a URL.
      const host = new URL(o.replaceAll('*', '1')).hostname;
      expect(['localhost', '127.0.0.1']).toContain(host);
    }
  });

  it('AC-5: the postgres default URI is the local read-only role on the dev database', () => {
    const url = new URL(pgDefault());
    expect(['postgres', 'localhost', '127.0.0.1']).toContain(url.hostname);
    expect(url.username).toBe('job_alerts_readonly');
    const db = /POSTGRES_DB:\s*(\S+)/.exec(read('docker-compose.yml'))?.[1];
    expect(db).toBeTruthy();
    expect(url.pathname.slice(1)).toBe(db);
  });

  it('AC-8: AGENTS.md has a Connected tools section', () => {
    const md = read('AGENTS.md');
    const start = md.search(/^## Connected tools\s*$/m);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = md.slice(start + 3);
    const end = rest.search(/^## /m);
    const section = end < 0 ? rest : rest.slice(0, end);
    for (const word of [
      'github',
      'postgres',
      'playwright',
      'GITHUB_MCP_TOKEN',
      'pnpm db:readonly-role',
    ]) {
      expect(section).toContain(word);
    }
    expect(section.toLowerCase()).toContain('read-only');
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['db:readonly-role']).toBeTruthy();
  });

  it('AC-10: the harness tests only read files', () => {
    expect(existsSync(join(REPO_ROOT, '.mcp.json'))).toBe(true);
    // Only the import lines are checked, and the module name is built at run time,
    // so this file doesn't match its own pattern.
    const imports = read('packages/harness/src/mcp.test.ts')
      .split('\n')
      .filter((line) => line.startsWith('import '));
    const forbidden = ['child', 'process'].join('_');
    expect(imports.some((line) => line.includes(forbidden))).toBe(false);
  });
});
