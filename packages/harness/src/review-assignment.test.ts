import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './agents.ts';

const read = (rel: string): string => readFileSync(join(REPO_ROOT, rel), 'utf8');

describe('review-assignment', () => {
  it('AC-1: CODEOWNERS has one rule, * owned by exactly the three maintainers', () => {
    const file = '.github/CODEOWNERS';
    expect(existsSync(join(REPO_ROOT, file)), file).toBe(true);
    const rules = read(file)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#'));
    expect(rules).toHaveLength(1);
    const [pattern, ...owners] = (rules[0] ?? '').split(/\s+/);
    expect(pattern).toBe('*');
    expect([...owners].sort()).toEqual(['@hutchibw', '@sbush92', '@waifupillowz']);
  });

  describe('pull_request_template.md', () => {
    const file = '.github/pull_request_template.md';
    const section = (): string => {
      const text = read(file);
      return (
        /^## Reviewer checklist[ \t]*\n([\s\S]*?)(?=^#{1,6}\s|^---\s*$|(?![\s\S]))/m.exec(
          text,
        )?.[1] ?? ''
      );
    };

    it('AC-2: has a Reviewer checklist section after Risks, before the footer', () => {
      const text = read(file);
      const risks = text.search(/^## Risks\s*$/m);
      const checklist = text.search(/^## Reviewer checklist\s*$/m);
      const footer = text.search(/human merges/i);
      expect(risks, '## Risks').toBeGreaterThan(-1);
      expect(checklist, '## Reviewer checklist').toBeGreaterThan(risks);
      expect(footer, 'footer').toBeGreaterThan(checklist);
    });

    it('AC-2: the checklist has four unticked items for signed commits, secrets, migration label and docs', () => {
      const items = section()
        .split('\n')
        .filter((l) => /^\s*- \[ \]/.test(l));
      expect(items.length).toBeGreaterThanOrEqual(4);
      const has = (re: RegExp) => items.some((i) => re.test(i));
      expect(has(/signed/i), 'signed commits').toBe(true);
      expect(has(/secret/i), 'secrets').toBe(true);
      expect(has(/migration-reviewed/), 'migration-reviewed label').toBe(true);
      expect(has(/docs/i), 'docs').toBe(true);
    });

    it('AC-2: the Spec: line and the pr-loop AC-1 sections are still present', () => {
      const text = read(file);
      expect(text).toMatch(/^Spec:/m);
      const headings = [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) =>
        (m[1] ?? '').toLowerCase(),
      );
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
  });

  it('AC-3: AGENTS.md Pull requests names CODEOWNERS and says reviews are requested, not required', () => {
    const agents = read('AGENTS.md');
    const section = /^## Pull requests\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(agents)?.[1] ?? '';
    expect(section).toContain('.github/CODEOWNERS');
    expect(section).toMatch(/maintainers?/i);
    expect(section).toMatch(/requested/i);
    expect(section).toMatch(/not required/i);
  });
});
