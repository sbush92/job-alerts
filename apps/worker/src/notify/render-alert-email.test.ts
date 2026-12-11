import { describe, expect, it } from 'vitest';
import { renderAlertEmail } from './render-alert-email.ts';

const watch = { id: 'watch-1', url: 'https://www.acme.com/careers' };
const unsubscribeUrl = 'https://app.example.org/unsubscribe/watch-1.c2lnbmF0dXJl';

function posting(n: number, matchedKeywords: string[] = ['engineer']) {
  return {
    title: `Job Title ${n}`,
    url: `https://www.acme.com/jobs/${n}`,
    matchedKeywords,
  };
}

describe('alert-email', () => {
  it('AC-1: one posting gives a "1 new job" subject and both bodies list title, URL and matched keyword', () => {
    const email = renderAlertEmail({
      watch,
      postings: [
        {
          title: 'Senior Engineer',
          url: 'https://www.acme.com/jobs/42',
          matchedKeywords: ['engineer'],
        },
      ],
      unsubscribeUrl,
    });

    expect(email.subject).toBe('1 new job: Senior Engineer');
    for (const body of [email.text, email.html]) {
      expect(body).toContain('Senior Engineer');
      expect(body).toContain('https://www.acme.com/jobs/42');
      expect(body).toContain('Matched: engineer');
    }
  });

  it('AC-1: the HTML body links the posting URL', () => {
    const email = renderAlertEmail({
      watch,
      postings: [
        {
          title: 'Senior Engineer',
          url: 'https://www.acme.com/jobs/42',
          matchedKeywords: ['engineer'],
        },
      ],
      unsubscribeUrl,
    });

    expect(email.html).toMatch(/href\s*=\s*["']https:\/\/www\.acme\.com\/jobs\/42["']/);
  });

  it('AC-2: three postings give "3 new jobs at <host without www.>" and are listed in the order given', () => {
    const postings = [posting(3), posting(1), posting(2)];
    const email = renderAlertEmail({ watch, postings, unsubscribeUrl });

    expect(email.subject).toBe('3 new jobs at acme.com');
    for (const body of [email.text, email.html]) {
      const positions = postings.map((p) => body.indexOf(p.title));
      for (const pos of positions) expect(pos).toBeGreaterThanOrEqual(0);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    }
  });

  it('AC-3: a posting with no matched keywords has no "Matched:" line', () => {
    const email = renderAlertEmail({ watch, postings: [posting(1, [])], unsubscribeUrl });

    expect(email.text).not.toContain('Matched:');
    expect(email.html).not.toContain('Matched:');
    expect(email.text).toContain('Job Title 1');
  });

  it('AC-3: only the posting without keywords loses its "Matched:" line', () => {
    const email = renderAlertEmail({
      watch,
      postings: [posting(1, []), posting(2, ['engineer'])],
      unsubscribeUrl,
    });

    for (const body of [email.text, email.html]) {
      expect(body.match(/Matched:/g)).toHaveLength(1);
    }
  });

  it('AC-4: the title is HTML-escaped in the HTML body and no <script> tag appears', () => {
    const email = renderAlertEmail({
      watch,
      postings: [
        {
          title: '<script>alert(1)</script> & Co',
          url: 'https://www.acme.com/jobs/1',
          matchedKeywords: ['engineer'],
        },
      ],
      unsubscribeUrl,
    });

    expect(email.html).toContain('&lt;script&gt;');
    expect(email.html).toContain('&amp; Co');
    expect(email.html.toLowerCase()).not.toContain('<script');
  });

  it('AC-4: matched keywords and posting URLs are HTML-escaped in the HTML body', () => {
    const email = renderAlertEmail({
      watch,
      postings: [
        {
          title: 'Engineer',
          url: 'https://www.acme.com/jobs?id=1&ref="x"',
          matchedKeywords: ['<b>dev</b>'],
        },
      ],
      unsubscribeUrl,
    });

    expect(email.html).toContain('&lt;b&gt;dev&lt;/b&gt;');
    expect(email.html).not.toContain('<b>dev</b>');
    expect(email.html).not.toContain('ref="x"');
    expect(email.html).not.toMatch(/id=1&ref/);
  });

  it('AC-5: a javascript: posting URL never becomes an href', () => {
    const email = renderAlertEmail({
      watch,
      postings: [{ title: 'Engineer', url: 'javascript:alert(1)', matchedKeywords: ['engineer'] }],
      unsubscribeUrl,
    });

    expect(email.html).not.toMatch(/href\s*=\s*["']?\s*javascript:/i);
    expect(email.html).toContain('Engineer');
  });

  it('AC-6: a 200-character title is cut to a subject of at most 120 characters ending with …', () => {
    const title = 'A'.repeat(200);
    const email = renderAlertEmail({
      watch,
      postings: [{ title, url: 'https://www.acme.com/jobs/1', matchedKeywords: [] }],
      unsubscribeUrl,
    });

    expect(email.subject.length).toBeLessThanOrEqual(120);
    expect(email.subject.endsWith('…')).toBe(true);
    expect(email.subject.startsWith('1 new job: AAAA')).toBe(true);
  });

  it.each([
    ['one posting', [posting(1)]],
    ['several postings', [posting(1), posting(2, [])]],
    ['a posting with no keywords', [posting(1, [])]],
  ])(
    'AC-7: with %s, both bodies contain the unsubscribe URL and the watched page URL',
    (_label, postings) => {
      const email = renderAlertEmail({ watch, postings, unsubscribeUrl });

      for (const body of [email.text, email.html]) {
        expect(body).toContain(unsubscribeUrl);
        expect(body).toContain(watch.url);
      }
    },
  );
});
