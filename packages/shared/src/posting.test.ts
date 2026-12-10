import { describe, expect, it } from 'vitest';
import { postingKey, postingSchema } from './posting.ts';

describe('posting-extraction', () => {
  describe('postingSchema (the contract AC-2 checks postings against)', () => {
    const valid = {
      key: 'https://www.example.org/jobs/1',
      title: 'Frontend Engineer',
      url: 'https://www.example.org/jobs/1',
    };

    it('AC-2: accepts a posting with a key, a title and an absolute http(s) URL', () => {
      expect(postingSchema.safeParse(valid).success).toBe(true);
      expect(
        postingSchema.safeParse({ ...valid, url: 'http://www.example.org/jobs/1' }).success,
      ).toBe(true);
    });

    it.each([
      ['an empty key', { ...valid, key: '' }],
      ['an empty title', { ...valid, title: '' }],
      ['a relative URL', { ...valid, url: '/jobs/1' }],
      ['a mailto: URL', { ...valid, url: 'mailto:jobs@example.org' }],
      ['a javascript: URL', { ...valid, url: 'javascript:void(0)' }],
      ['an ftp: URL', { ...valid, url: 'ftp://www.example.org/jobs/1' }],
      ['a missing url', { key: valid.key, title: valid.title }],
      ['an extra key', { ...valid, location: 'Berlin' }],
    ])('AC-2: rejects a posting with %s', (_label, input) => {
      expect(postingSchema.safeParse(input).success).toBe(false);
    });
  });

  describe('postingKey', () => {
    it.each([
      [
        'scheme and host case',
        ['https://www.example.org/jobs/1', 'HTTPS://WWW.Example.ORG/jobs/1'],
      ],
      [
        'fragment',
        [
          'https://www.example.org/jobs/1',
          'https://www.example.org/jobs/1#apply',
          'https://www.example.org/jobs/1#',
        ],
      ],
      [
        'default port (https)',
        ['https://www.example.org/jobs/1', 'https://www.example.org:443/jobs/1'],
      ],
      [
        'default port (http)',
        ['http://www.example.org/jobs/1', 'http://www.example.org:80/jobs/1'],
      ],
      [
        'utm_* parameters',
        [
          'https://www.example.org/jobs/1',
          'https://www.example.org/jobs/1?utm_source=linkedin',
          'https://www.example.org/jobs/1?utm_source=x&utm_medium=email&utm_campaign=winter',
        ],
      ],
      [
        'utm_* parameters next to a kept parameter',
        [
          'https://www.example.org/jobs?id=7',
          'https://www.example.org/jobs?utm_source=x&id=7',
          'https://www.example.org/jobs?id=7&utm_content=banner',
        ],
      ],
      ['trailing slash', ['https://www.example.org/jobs/1', 'https://www.example.org/jobs/1/']],
      [
        'query-parameter order',
        [
          'https://www.example.org/jobs?a=1&b=2&c=3',
          'https://www.example.org/jobs?c=3&a=1&b=2',
          'https://www.example.org/jobs?b=2&c=3&a=1',
        ],
      ],
      [
        'all of them combined',
        [
          'https://www.example.org/jobs/view?dept=eng&id=42',
          'HTTPS://www.EXAMPLE.org:443/jobs/view/?utm_source=x&id=42&dept=eng#apply',
        ],
      ],
    ])('AC-17: URLs that differ only by %s give the same key', (_label, urls) => {
      const keys = urls.map((url) => postingKey(url));
      expect(keys[0]).toEqual(expect.any(String));
      expect(keys[0]).not.toBe('');
      expect(new Set(keys).size).toBe(1);
    });

    it.each([
      ['path', 'https://www.example.org/jobs/a', 'https://www.example.org/jobs/b'],
      [
        'non-tracking query value',
        'https://www.example.org/jobs?id=1',
        'https://www.example.org/jobs?id=2',
      ],
      ['path case', 'https://www.example.org/Jobs/A', 'https://www.example.org/jobs/a'],
    ])('AC-18: URLs that differ by %s give different keys', (_label, a, b) => {
      expect(postingKey(a)).not.toBe(postingKey(b));
    });

    it('AC-19: a posting whose title changes but whose URL does not keeps its key', () => {
      const url = 'https://www.example.org/company/careers/roles/frontend-engineer';
      const before = { key: postingKey(url), title: 'Frontend Engineer', url };
      const after = { key: postingKey(url), title: 'Senior Frontend Engineer (m/f/d)', url };

      expect(after.key).toBe(before.key);
      expect(postingSchema.safeParse(before).success).toBe(true);
      expect(postingSchema.safeParse(after).success).toBe(true);
    });
  });
});
