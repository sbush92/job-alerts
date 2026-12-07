import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CAREERS_PAGES_DIR, checkFixture, listFixtures, loadFixture } from './fixtures.ts';

const validMeta = {
  source: 'synthetic',
  url: 'https://careers.example.com/jobs',
  capturedAt: '2026-12-06',
  contentType: 'text/html',
  strategy: 'css-selectors',
};

describe('test-pyramid', () => {
  describe('saved career pages', () => {
    const slugs = listFixtures();

    it('AC-3: has at least one fixture', () => {
      expect(slugs.length).toBeGreaterThan(0);
    });

    it.each(slugs)('AC-3: fixture %s is valid', (slug) => {
      expect(checkFixture(slug)).toEqual([]);
    });

    it.each(slugs)('AC-4: fixture %s loads expected.json unchanged', (slug) => {
      const raw = JSON.parse(
        readFileSync(join(CAREERS_PAGES_DIR, slug, 'expected.json'), 'utf8'),
      ) as { postings: unknown[] };
      expect(loadFixture(slug).expected).toEqual(raw.postings);
    });

    it('AC-5: seeds schema-org, css-selectors and an empty page', () => {
      const fixtures = slugs.map((slug) => loadFixture(slug));
      const strategies = new Set(fixtures.map((fixture) => fixture.meta.strategy));
      expect(strategies).toContain('schema-org');
      expect(strategies).toContain('css-selectors');
      expect(fixtures.some((fixture) => fixture.expected.length === 0)).toBe(true);
    });
  });

  describe('checkFixture and loadFixture', () => {
    let root: string;
    const write = (slug: string, files: Record<string, string | object>) => {
      mkdirSync(join(root, slug), { recursive: true });
      for (const [name, content] of Object.entries(files)) {
        writeFileSync(
          join(root, slug, name),
          typeof content === 'string' ? content : JSON.stringify(content),
        );
      }
    };

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'careers-pages-'));
    });
    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it('AC-3: reports each missing file', () => {
      write('empty-dir', {});
      expect(checkFixture('empty-dir', root)).toEqual([
        'fixture.json is missing',
        'expected.json is missing',
      ]);
    });

    it('AC-3: reports invalid metadata, a body that does not match contentType and bad postings', () => {
      write('broken', {
        'fixture.json': { ...validMeta, source: 'scraped', contentType: 'application/json' },
        'page.html': '<html></html>',
        'expected.json': { postings: [{ title: ' ', url: '/jobs/1' }] },
      });
      const problems = checkFixture('broken', root).join('\n');
      expect(problems).toMatch(/fixture\.json is invalid: source/);
      expect(problems).toMatch(/expected\.json is invalid: postings\.0\.title.*postings\.0\.url/s);

      write('wrong-body', {
        'fixture.json': { ...validMeta, contentType: 'application/json', strategy: 'json-feed' },
        'page.json': '{ not json',
        'expected.json': { postings: [] },
      });
      expect(checkFixture('wrong-body', root)).toEqual([
        expect.stringMatching(/^page\.json is not valid JSON/),
      ]);

      write('No_Kebab', {
        'fixture.json': validMeta,
        'page.html': '',
        'expected.json': { postings: [{ title: 'Engineer', url: 'ftp://example.com/1' }] },
      });
      expect(checkFixture('No_Kebab', root)).toEqual([
        'directory name must be kebab-case',
        'page.html is empty',
        expect.stringMatching(/^expected\.json is invalid: postings\.0\.url/),
      ]);
    });

    it('AC-4: loads metadata, body and expected postings in page order', () => {
      // Deliberately not alphabetical: the loader must keep the file's order.
      const postings = [
        { title: 'Zeta Engineer', url: 'https://careers.example.com/jobs/2' },
        { title: 'Alpha Designer', url: 'https://careers.example.com/jobs/1' },
      ];
      write('good-page', {
        'fixture.json': validMeta,
        'page.html': '<li>Zeta Engineer</li><li>Alpha Designer</li>',
        'expected.json': { postings },
      });
      expect(loadFixture('good-page', root)).toEqual({
        slug: 'good-page',
        meta: validMeta,
        body: '<li>Zeta Engineer</li><li>Alpha Designer</li>',
        expected: postings,
      });
    });

    it('AC-4: throws for an unknown slug and lists the slugs that exist', () => {
      write('alpha', {});
      write('beta', {});
      expect(() => loadFixture('gamma', root)).toThrow(/Unknown fixture "gamma".*alpha, beta/);
    });

    it('AC-4: throws for an invalid fixture and names its problems', () => {
      write('half-done', { 'fixture.json': validMeta });
      expect(() => loadFixture('half-done', root)).toThrow(
        /Fixture "half-done" is invalid: page\.html is missing.*expected\.json is missing/,
      );
    });
  });
});
