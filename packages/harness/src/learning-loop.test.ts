import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './agents.ts';
import { loadSkills } from './skills.ts';

const read = (rel: string): string => {
  const file = join(REPO_ROOT, rel);
  if (!existsSync(file)) throw new Error(`${rel} is missing`);
  return readFileSync(file, 'utf8');
};

/** Text under a `## <heading>` until the next `## ` heading. */
function section(text: string, heading: RegExp): string {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^##\s/.test(l) && heading.test(l));
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
}

describe('learning-loop', () => {
  describe('retro skill', () => {
    const retro = () => {
      const found = loadSkills().find((s) => s.dir === 'retro');
      if (!found) throw new Error('.claude/skills/retro/SKILL.md is missing');
      return found;
    };

    it('AC-6: loads with the other skills, with a matching name and description', () => {
      const { frontmatter, body } = retro();
      expect(frontmatter['name']).toBe('retro');
      expect(frontmatter['description']).toMatch(/Use (when|for)/);
      expect(body.trim().length).toBeGreaterThan(0);
    });

    it('AC-6: names the collect command, the template and the skills it hands off to', () => {
      const { body } = retro();
      expect(body).toContain('pnpm retro:collect');
      expect(body).toContain('docs/retros/_template.md');
      expect(body).toContain('write-spec');
      expect(body).toContain('open-pr');
    });

    it('AC-6: has a "Never in a retro" section with the three rules', () => {
      const text = retro().body;
      const never = text.match(/Never in a retro[\s\S]*/i)?.[0] ?? '';
      expect(never, 'no "Never in a retro" text').not.toBe('');
      expect(never).toMatch(/edit[^\n]*test[^\n]*pass/i);
      expect(never).toMatch(/weaken[^\n]*(guardrail|sandbox|hook|permission)/i);
      expect(never).toMatch(
        /approved spec[^\n]*acceptance criteria|acceptance criteria[^\n]*approved spec/i,
      );
    });
  });

  describe('retro records', () => {
    it('AC-7: the template has the five sections', () => {
      const text = read('docs/retros/_template.md');
      for (const heading of [
        'Data',
        'What needed a human',
        'Root causes',
        'Changes',
        'Carried over',
      ]) {
        expect(text, heading).toMatch(new RegExp(`^##\\s+${heading}\\s*$`, 'm'));
      }
    });

    it('AC-7: the README has a lessons log table with date, lesson, encoded in, link', () => {
      const text = read('docs/retros/README.md');
      const header = text.split('\n').find((l) => /^\|.*\|$/.test(l) && /date/i.test(l)) ?? '';
      expect(header, 'no lessons log table header').not.toBe('');
      for (const column of [/date/i, /lesson/i, /encoded in/i, /link/i]) {
        expect(header).toMatch(column);
      }
    });
  });

  describe('AGENTS.md', () => {
    it('AC-8: has a Learning loop section naming the skill, the weekly cadence and human approval', () => {
      const body = section(read('AGENTS.md'), /Learning loop/i);
      expect(body, 'no "Learning loop" section').not.toBe('');
      expect(body).toMatch(/retro/);
      expect(body).toMatch(/weekly|every Monday|each Monday/i);
      expect(body).toMatch(/human[^\n]*(approv|merge)|(approv|merge)[^\n]*human/i);
    });

    it('AC-8: Commands block lists pnpm retro:collect', () => {
      const commands = section(read('AGENTS.md'), /^##\s+Commands/);
      expect(commands).toContain('pnpm retro:collect');
    });
  });

  describe('retro:collect script', () => {
    it('AC-5: the root script runs the entry directly, with no pnpm --filter wrapper', () => {
      const pkg = JSON.parse(read('package.json')) as { scripts?: Record<string, string> };
      const script = pkg.scripts?.['retro:collect'] ?? '';
      expect(script).toContain('node packages/retro/src/bin/collect.ts');
      expect(script).not.toMatch(/pnpm|--filter/);
    });

    it('AC-5: the entry exits 2 on an invalid date, before any gh call', () => {
      const result = spawnSync(
        process.execPath,
        ['packages/retro/src/bin/collect.ts', '--since', 'nope'],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          env: { PATH: '/nonexistent' },
        },
      );
      expect(result.status).toBe(2);
      expect(result.stderr.trim().length).toBeGreaterThan(0);
    });
  });

  describe('retro workflow', () => {
    const yml = (): string => read('.github/workflows/retro.yml');

    it('AC-11: runs on a Monday weekly cron and workflow_dispatch', () => {
      const text = yml();
      expect(text).toMatch(/^\s*schedule:/m);
      expect(text).toMatch(/^\s*workflow_dispatch:/m);
      const crons = [...text.matchAll(/cron:\s*['"]?([^'"\n#]+)/g)].map((m) => (m[1] ?? '').trim());
      expect(crons.length).toBeGreaterThan(0);
      for (const cron of crons) {
        const fields = cron.split(/\s+/);
        expect(fields, cron).toHaveLength(5);
        expect(fields[4], cron).toMatch(/^(1|MON)$/i);
      }
    });

    it('AC-11: permissions are exactly contents, issues, pull-requests and actions as listed', () => {
      const lines = yml().split('\n');
      const blocks: string[][] = [];
      lines.forEach((line, i) => {
        const m = line.match(/^(\s*)permissions:\s*(.*)$/);
        if (!m) return;
        const indent = (m[1] ?? '').length;
        const entries: string[] = [];
        for (const next of lines.slice(i + 1)) {
          if (next.trim() === '') continue;
          if (next.length - next.trimStart().length <= indent) break;
          entries.push(next.trim());
        }
        blocks.push(entries.sort());
      });
      expect(blocks.length).toBeGreaterThan(0);
      for (const entries of blocks)
        expect(entries).toEqual([
          'actions: read',
          'contents: read',
          'issues: write',
          'pull-requests: read',
        ]);
    });

    it('AC-11: sets up Node from .nvmrc, installs frozen and runs pnpm retro:collect', () => {
      const text = yml();
      expect(text).toMatch(/uses:\s*actions\/setup-node@/);
      expect(text).toMatch(/node-version-file:\s*['"]?\.nvmrc/);
      expect(text).toContain('pnpm install --frozen-lockfile');
      expect(text).toContain('pnpm retro:collect');
    });

    it('AC-11: opens the issue with gh issue create --body-file, no interpolated text', () => {
      const create = yml()
        .split('\n')
        .filter((l) => l.includes('gh issue create'));
      expect(create.length).toBeGreaterThan(0);
      for (const line of create) {
        expect(line).not.toContain('${{');
      }
      const text = yml();
      expect(text).toMatch(/gh issue create[\s\S]*--body-file/);
    });

    it('AC-5 (retro-collect-accuracy): the issue title uses the date 7 days ago, not today', () => {
      const text = yml();
      const start = text.indexOf('gh issue create');
      expect(start).toBeGreaterThanOrEqual(0);
      const create = text.slice(start).split(/\n\s*env:/)[0] ?? '';
      expect(create).toContain("$(date -u -d '7 days ago' +%F)");
      expect(create).not.toContain('$(date -u +%F)');
    });

    it('AC-11: GH_TOKEN is not set at workflow or job level, only on steps', () => {
      const lines = yml().split('\n');
      lines.forEach((line, i) => {
        if (!/^\s*GH_TOKEN:/.test(line)) return;
        const indent = line.length - line.trimStart().length;
        // find the enclosing `env:` line and its indent
        let j = i - 1;
        while (j >= 0 && !/^\s*env:/.test(lines[j] ?? '')) j--;
        const envIndent = (lines[j] ?? '').length - (lines[j] ?? '').trimStart().length;
        expect(indent).toBeGreaterThan(envIndent);
        // a step-level env sits under a `- run:`/`- name:`/`- uses:` item, deeper than job keys
        expect(
          envIndent,
          `GH_TOKEN at line ${i + 1} is in a top-level or job-level env`,
        ).toBeGreaterThanOrEqual(8);
      });
      expect(yml()).toContain('GH_TOKEN');
    });

    it('AC-11: every uses: is pinned to a version tag or commit', () => {
      const uses = [...yml().matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1] ?? '');
      expect(uses.length).toBeGreaterThan(0);
      for (const u of uses) expect(u, u).toMatch(/@(v\d+[\w.]*|[0-9a-f]{40})$/);
    });
  });
});
