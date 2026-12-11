import net from 'node:net';
import { postingSchema } from '@job-alerts/shared';
import { listFixtures, loadFixture, type CareersPageFixture } from '@job-alerts/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extract, extractWithRules, type ExtractResult } from './index.ts';
import { rules } from './rules.ts';

const MVP_STRATEGIES = new Set(['schema-org', 'css-selectors']);
// Failure fixture: its host has a CSS rule but the list container is gone (AC-9).
const LAYOUT_CHANGED = 'synthetic-css-layout-changed';

// The host and markup of synthetic-css-job-list, which has a CSS-selector rule.
const RULED_URL = 'https://www.example.org/company/careers/';
const UNKNOWN_URL = 'https://unknown.example.com/careers';
const HTML = 'text/html';

const allFixtures = listFixtures();
const mvpFixtures = allFixtures.filter(
  (slug) => slug !== LAYOUT_CHANGED && MVP_STRATEGIES.has(loadFixture(slug).meta.strategy),
);

function run(fixture: CareersPageFixture): ExtractResult {
  return extract({
    body: fixture.body,
    url: fixture.meta.url,
    contentType: fixture.meta.contentType,
  });
}

function runSlug(slug: string): ExtractResult {
  return run(loadFixture(slug));
}

/** Asserts the result is ok and returns its postings as { title, url }. */
function okPostings(result: ExtractResult): { title: string; url: string }[] {
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) throw new Error(`expected ok: true, got ${result.reason}: ${result.message}`);
  return result.postings.map(({ title, url }) => ({ title, url }));
}

const ORGANIZATION_JSON_LD = `<script type="application/ld+json">
  { "@context": "https://schema.org", "@type": "Organization", "name": "Example Org", "url": "https://www.example.org" }
</script>`;

/** A page with synthetic-css-job-list's markup: ul.jobs > li.job-card > a.job-card__link > span.job-card__title. */
function jobListPage(items: string[], head = ''): string {
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Careers</title>${head}</head>
  <body>
    <nav><a href="/">Home</a></nav>
    <ul class="jobs">
      ${items.join('\n      ')}
    </ul>
    <footer><a href="/legal">Legal</a></footer>
  </body>
</html>`;
}

function card(title: string, href?: string): string {
  const span = `<span class="job-card__title">${title}</span>`;
  const inner = href === undefined ? span : `<a class="job-card__link" href="${href}">${span}</a>`;
  return `<li class="job-card">${inner}<span class="job-card__meta">Berlin</span></li>`;
}

describe('posting-extraction', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Fixtures

  it('AC-1: finds MVP-strategy fixtures to check', () => {
    expect(mvpFixtures.length).toBeGreaterThan(0);
  });

  it.each(mvpFixtures)(
    'AC-1: %s extracts exactly expected.json with its fixture strategy',
    (slug) => {
      const fixture = loadFixture(slug);
      const result = run(fixture);
      expect(okPostings(result)).toEqual(fixture.expected);
      expect(result).toMatchObject({ ok: true, strategy: fixture.meta.strategy });
    },
  );

  it.each(allFixtures)('AC-2: %s yields only valid postings with unique keys', (slug) => {
    const result = runSlug(slug);
    if (!result.ok) return;
    for (const posting of result.postings) {
      expect(postingSchema.safeParse(posting).success, JSON.stringify(posting)).toBe(true);
    }
    const keys = result.postings.map((posting) => posting.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  // schema.org JSON-LD

  it('AC-3: synthetic-schema-org-jobposting returns its 3 JobPostings with relative URLs resolved', () => {
    const result = runSlug('synthetic-schema-org-jobposting');
    expect(result).toMatchObject({ ok: true, strategy: 'schema-org' });
    expect(okPostings(result)).toEqual([
      {
        title: 'Senior Backend Engineer',
        url: 'https://careers.example.com/jobs/101-senior-backend-engineer',
      },
      {
        title: 'Product Designer (Contract)',
        url: 'https://careers.example.com/jobs/102-product-designer',
      },
      {
        title: 'Data Engineer – Platform',
        url: 'https://careers.example.com/jobs/103-data-engineer-platform',
      },
    ]);
  });

  it('AC-4: JobPosting nodes in @graph and with @type ["JobPosting"] are all returned', () => {
    const result = runSlug('synthetic-schema-org-graph');
    expect(result).toMatchObject({ ok: true, strategy: 'schema-org' });
    expect(okPostings(result)).toEqual([
      { title: 'Site Reliability Engineer', url: 'https://jobs.example.com/careers/sre-201' },
      {
        title: 'Technical Writer',
        url: 'https://jobs.example.com/careers/technical-writer-202',
      },
      {
        title: 'Engineering Manager, Payments',
        url: 'https://jobs.example.com/careers/engineering-manager-203',
      },
    ]);
  });

  it('AC-5: a malformed JSON-LD block is skipped and the 2 valid JobPostings are returned', () => {
    const result = runSlug('synthetic-schema-org-malformed');
    expect(result).toMatchObject({ ok: true, strategy: 'schema-org' });
    expect(okPostings(result)).toHaveLength(2);
  });

  it('AC-6: JSON-LD with no JobPosting on a ruled host falls through to css-selectors', () => {
    const fixture = loadFixture('synthetic-css-job-list');
    const body = fixture.body.replace('</head>', `${ORGANIZATION_JSON_LD}\n</head>`);
    expect(body).toContain('"Organization"');

    const result = extract({ body, url: RULED_URL, contentType: HTML });
    expect(result).toMatchObject({ ok: true, strategy: 'css-selectors' });
    expect(okPostings(result)).toHaveLength(4);
  });

  // CSS selectors

  it('AC-7: synthetic-css-job-list returns its 4 postings and none of the nav, aside or footer links', () => {
    const result = runSlug('synthetic-css-job-list');
    const postings = okPostings(result);
    expect(postings).toHaveLength(4);
    const urls = postings.map((posting) => posting.url);
    for (const notAJob of [
      'https://www.example.org/',
      'https://www.example.org/company/careers/',
      'https://www.example.org/company/careers/benefits',
      'https://www.example.org/company/careers/talent-community',
      'https://www.example.org/legal',
    ]) {
      expect(urls).not.toContain(notAJob);
    }
  });

  it('AC-8: synthetic-empty-careers is ok with 0 postings', () => {
    expect(runSlug('synthetic-empty-careers')).toEqual({
      ok: true,
      strategy: 'css-selectors',
      postings: [],
    });
  });

  it('AC-9: a ruled host whose list selector matches nothing is layout-changed', () => {
    const result = runSlug(LAYOUT_CHANGED);
    expect(result).toMatchObject({ ok: false, reason: 'layout-changed' });
    if (result.ok) throw new Error('expected ok: false');
    expect(result.message.trim()).not.toBe('');
  });

  // Failure paths

  it('AC-10: no JobPosting JSON-LD and no CSS rule for the host is unsupported-page', () => {
    const body = jobListPage(
      [card('Frontend Engineer', '/jobs/1'), card('Backend Engineer', '/jobs/2')],
      ORGANIZATION_JSON_LD,
    );
    const result = extract({ body, url: UNKNOWN_URL, contentType: HTML });
    expect(result).toMatchObject({ ok: false, reason: 'unsupported-page' });
  });

  const badBodies: [string, string, string][] = [
    ['an empty body', '', HTML],
    ['plain text', 'We are hiring! Email jobs@example.org.', 'text/plain'],
    ['a JSON body', '{"jobs":[{"title":"Frontend Engineer","url":"/jobs/1"}]}', 'application/json'],
    ['binary-looking garbage', '\u0000\u0001�<<>>&&;;\u0007%PDF-1.7', 'application/octet-stream'],
    [
      'HTML truncated mid-tag',
      '<!doctype html><html><head><script type="application/ld+json">{"@type":"JobPosting","title":"A"</script></head><body><ul class="jobs"><li class="job-card"><a class="job-card__link" href="/jo',
      HTML,
    ],
  ];
  const hosts: [string, string][] = [
    ['a ruled host', RULED_URL],
    ['an unknown host', UNKNOWN_URL],
  ];
  it.each(
    badBodies.flatMap(([label, body, contentType]) =>
      hosts.map(([hostLabel, url]) => [label, hostLabel, body, url, contentType] as const),
    ),
  )('AC-11: %s on %s does not throw', (_label, _hostLabel, body, url, contentType) => {
    let result: ExtractResult | undefined;
    expect(() => {
      result = extract({ body, url, contentType });
    }).not.toThrow();
    expect(typeof result?.ok).toBe('boolean');
  });

  it('AC-12: extracting every fixture makes no network request', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect');
    for (const slug of allFixtures) runSlug(slug);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(connectSpy).toHaveBeenCalledTimes(0);
  });

  // Normalising

  it('AC-13: titles from synthetic-css-job-list are decoded, collapsed and trimmed', () => {
    const titles = okPostings(runSlug('synthetic-css-job-list')).map((posting) => posting.title);
    expect(titles).toContain('Frontend Engineer');
    expect(titles).toContain('QA & Release Lead');
    expect(titles).toContain('Ingénieur logiciel — Données');
  });

  it('AC-13: a JSON-LD title with entities, spaces and line breaks is normalised', () => {
    const body = `<!doctype html><html><head>
<script type="application/ld+json">
  { "@context": "https://schema.org", "@type": "JobPosting", "title": "  Senior\\n  QA &amp; Ops  ", "url": "/jobs/qa-ops" }
</script></head><body></body></html>`;
    const result = extract({ body, url: UNKNOWN_URL, contentType: HTML });
    expect(okPostings(result)).toEqual([
      { title: 'Senior QA & Ops', url: 'https://unknown.example.com/jobs/qa-ops' },
    ]);
  });

  it('AC-14: items with no usable link or an empty title are dropped', () => {
    const body = jobListPage([
      card('No Link Role'),
      card('Valid Role One', 'roles/valid-one'),
      card('Empty Href Role', ''),
      card('Script Role', 'javascript:void(0)'),
      card('Mail Role', 'mailto:jobs@example.org'),
      card('Phone Role', 'tel:+15555550100'),
      card('   \n   ', 'roles/blank-title'),
      card('Valid Role Two', 'https://jobs.example.org/apply/9001'),
    ]);
    const result = extract({ body, url: RULED_URL, contentType: HTML });
    expect(okPostings(result)).toEqual([
      { title: 'Valid Role One', url: 'https://www.example.org/company/careers/roles/valid-one' },
      { title: 'Valid Role Two', url: 'https://jobs.example.org/apply/9001' },
    ]);
  });

  it('AC-15: a posting linked more than once is returned once, at its first position', () => {
    const body = jobListPage([
      card('Role A', 'roles/a'),
      card('Role B', 'roles/b'),
      card('Role A (again)', 'roles/a'),
      card('Role A (apply link)', 'roles/a#apply'),
      card('Role A (tracked)', 'roles/a?utm_source=x'),
      card('Role C', 'roles/c'),
    ]);
    const result = extract({ body, url: RULED_URL, contentType: HTML });
    expect(okPostings(result)).toEqual([
      { title: 'Role A', url: 'https://www.example.org/company/careers/roles/a' },
      { title: 'Role B', url: 'https://www.example.org/company/careers/roles/b' },
      { title: 'Role C', url: 'https://www.example.org/company/careers/roles/c' },
    ]);
  });

  it.each(allFixtures)('AC-16: extracting %s twice gives deeply equal results', (slug) => {
    const fixture = loadFixture(slug);
    expect(run(fixture)).toEqual(run(fixture));
  });

  it("Decision 3: a rule's dropParams apply to schema-org and css-selectors keys alike", () => {
    const withDropParams = rules.map((rule) =>
      rule.host === 'www.example.org' ? { ...rule, dropParams: ['sid'] } : rule,
    );
    const href = '/j/1?sid=abc';
    const jsonLd = `<script type="application/ld+json">
  { "@context": "https://schema.org", "@type": "JobPosting", "title": "Role One", "url": "${href}" }
</script>`;
    const schemaOrg = extractWithRules(
      { body: jobListPage([], jsonLd), url: RULED_URL, contentType: HTML },
      withDropParams,
    );
    const css = extractWithRules(
      { body: jobListPage([card('Role One', href)]), url: RULED_URL, contentType: HTML },
      withDropParams,
    );

    expect(schemaOrg).toMatchObject({ ok: true, strategy: 'schema-org' });
    expect(css).toMatchObject({ ok: true, strategy: 'css-selectors' });
    if (!schemaOrg.ok || !css.ok) throw new Error('expected both strategies to succeed');
    const expected = {
      key: 'https://www.example.org/j/1',
      title: 'Role One',
      url: 'https://www.example.org/j/1?sid=abc',
    };
    expect(schemaOrg.postings).toEqual([expected]);
    expect(css.postings).toEqual([expected]);
  });
});
