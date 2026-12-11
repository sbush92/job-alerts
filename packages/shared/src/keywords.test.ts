import { describe, expect, it } from 'vitest';
import { keywordListSchema, matchPosting, watchKeywordsSchema } from './keywords.ts';

type Case = {
  title: string;
  include: string[];
  exclude?: string[];
  matches: boolean;
  matchedKeywords?: string[];
};

function check({ title, include, exclude = [], matches, matchedKeywords }: Case) {
  const result = matchPosting({ title }, { include, exclude });
  expect(result.matches).toBe(matches);
  if (matchedKeywords !== undefined) {
    expect(result.matchedKeywords).toEqual(matchedKeywords);
  }
  if (!matches) {
    expect(result.matchedKeywords).toEqual([]);
  }
}

// "Café" with a decomposed é: "e" followed by U+0301 COMBINING ACUTE ACCENT.
const combiningCafeTitle = 'Café Manager';

describe('keyword-matching', () => {
  describe('matchPosting', () => {
    it('AC-1: a whole-word include keyword matches and is reported', () => {
      check({
        title: 'Senior Software Engineer',
        include: ['engineer'],
        matches: true,
        matchedKeywords: ['engineer'],
      });
    });

    it('AC-2: case is ignored in both the title and the keyword', () => {
      check({
        title: 'SENIOR ENGINEER',
        include: ['Engineer'],
        matches: true,
        matchedKeywords: ['Engineer'],
      });
    });

    it.each<Case>([
      { title: 'JavaScript Developer', include: ['java'], matches: false },
      {
        title: 'Senior Java Developer',
        include: ['java'],
        matches: true,
        matchedKeywords: ['java'],
      },
    ])('AC-3: include ["java"] on "$title" → matches $matches (whole words only)', (c) => {
      check(c);
    });

    it.each<Case>([
      {
        title: 'Machine-Learning Engineer',
        include: ['machine learning'],
        matches: true,
        matchedKeywords: ['machine learning'],
      },
      { title: 'Machine Vision and Learning Lead', include: ['machine learning'], matches: false },
    ])(
      'AC-4: include ["machine learning"] on "$title" → matches $matches (consecutive words)',
      (c) => {
        check(c);
      },
    );

    it.each<Case>([
      { title: 'C++ Developer', include: ['c++'], matches: true, matchedKeywords: ['c++'] },
      { title: 'C++ Developer', include: ['c#'], matches: false },
      { title: 'C# Developer', include: ['c#'], matches: true, matchedKeywords: ['c#'] },
      { title: 'C# Developer', include: ['c++'], matches: false },
      { title: 'C Developer', include: ['c++'], matches: false },
      { title: 'C Developer', include: ['c#'], matches: false },
    ])('AC-5: include $include on "$title" → matches $matches', (c) => {
      check(c);
    });

    it.each([
      { include: ['java'], title: 'Java+Kotlin Engineer' },
      { include: ['kotlin'], title: 'Java+Kotlin Engineer' },
      { include: ['engineer'], title: 'Engineer#2' },
    ])(
      'AC-5: a + or # inside a word is a separator: $include matches "$title"',
      ({ include, title }) => {
        expect(matchPosting({ title }, { include, exclude: [] }).matches).toBe(true);
      },
    );

    it('AC-5: with both keywords listed, each title reports only its own language', () => {
      const keywords = { include: ['c++', 'c#'], exclude: [] };
      expect(matchPosting({ title: 'C++ Developer' }, keywords)).toEqual({
        matches: true,
        matchedKeywords: ['c++'],
      });
      expect(matchPosting({ title: 'C# Developer' }, keywords)).toEqual({
        matches: true,
        matchedKeywords: ['c#'],
      });
      expect(matchPosting({ title: 'C Developer' }, keywords)).toEqual({
        matches: false,
        matchedKeywords: [],
      });
    });

    it.each<Case>([
      { title: 'CAFÉ Manager', include: ['café'], matches: true, matchedKeywords: ['café'] },
      { title: combiningCafeTitle, include: ['café'], matches: true, matchedKeywords: ['café'] },
    ])('AC-6: include ["café"] on $title matches (Unicode normalisation)', (c) => {
      expect(combiningCafeTitle).not.toBe('Café Manager');
      expect(combiningCafeTitle.normalize('NFC')).toBe('Café Manager');
      check(c);
    });

    it('AC-7: any one include keyword is enough', () => {
      check({
        title: 'Frontend Developer',
        include: ['engineer', 'developer'],
        matches: true,
        matchedKeywords: ['developer'],
      });
    });

    it.each<Case>([
      {
        title: 'Software Engineer / Developer',
        include: ['engineer', 'developer'],
        matches: true,
        matchedKeywords: ['engineer', 'developer'],
      },
      {
        title: 'Software Engineer / Developer',
        include: ['developer', 'engineer'],
        matches: true,
        matchedKeywords: ['developer', 'engineer'],
      },
    ])('AC-8: include $include lists matches in include-list order', (c) => {
      check(c);
    });

    it('AC-9: an exclude match overrides an include match', () => {
      check({
        title: 'Senior Engineer',
        include: ['engineer'],
        exclude: ['senior'],
        matches: false,
        matchedKeywords: [],
      });
    });

    it.each(['Senior Software Engineer', 'Barista', '', '!!!'])(
      'AC-10: empty include and exclude lists match %j with no matched keywords',
      (title) => {
        expect(matchPosting({ title }, { include: [], exclude: [] })).toEqual({
          matches: true,
          matchedKeywords: [],
        });
      },
    );

    it.each<Case>([
      { title: 'Engineering Intern', include: [], exclude: ['intern'], matches: false },
      {
        title: 'Engineer',
        include: [],
        exclude: ['intern'],
        matches: true,
        matchedKeywords: [],
      },
    ])('AC-11: empty include, exclude ["intern"] on "$title" → matches $matches', (c) => {
      check(c);
    });

    it.each(['', '   ', '---', '!?/ & *'])(
      'AC-12: include ["engineer"] on title %j does not match',
      (title) => {
        check({ title, include: ['engineer'], matches: false, matchedKeywords: [] });
      },
    );
  });

  describe('watchKeywordsSchema', () => {
    it('AC-13: trims keywords', () => {
      expect(
        watchKeywordsSchema.parse({
          include: ['  engineer  ', '\tdeveloper\n'],
          exclude: [' senior '],
        }),
      ).toEqual({ include: ['engineer', 'developer'], exclude: ['senior'] });
    });

    it('AC-13: accepts a keyword of exactly 50 characters and a list of exactly 20', () => {
      const twenty = Array.from({ length: 20 }, (_, i) => `keyword${i}`);
      const fifty = 'a'.repeat(50);
      expect(watchKeywordsSchema.safeParse({ include: twenty, exclude: [fifty] }).success).toBe(
        true,
      );
    });

    const tooMany = Array.from({ length: 21 }, (_, i) => `keyword${i}`);
    const tooLong = 'a'.repeat(51);

    it.each([
      ['an empty keyword', ''],
      ['a whitespace-only keyword', '   '],
      ['a keyword over 50 characters', tooLong],
    ])('AC-13: rejects %s and names the list', (_label, bad) => {
      for (const list of ['include', 'exclude'] as const) {
        const input = { include: ['engineer'], exclude: ['senior'], [list]: [bad] };
        const result = watchKeywordsSchema.safeParse(input);
        expect(result.success).toBe(false);
        expect(result.error?.issues.some((issue) => issue.path[0] === list)).toBe(true);
      }
    });

    it('AC-13: rejects a list over 20 keywords and names the list', () => {
      for (const list of ['include', 'exclude'] as const) {
        const input = { include: [], exclude: [], [list]: tooMany };
        const result = watchKeywordsSchema.safeParse(input);
        expect(result.success).toBe(false);
        expect(result.error?.issues.some((issue) => issue.path[0] === list)).toBe(true);
      }
    });

    it('AC-13: keywordListSchema enforces the same rules on one list', () => {
      expect(keywordListSchema.parse([' engineer '])).toEqual(['engineer']);
      expect(keywordListSchema.safeParse(['']).success).toBe(false);
      expect(keywordListSchema.safeParse([tooLong]).success).toBe(false);
      expect(keywordListSchema.safeParse(tooMany).success).toBe(false);
    });

    it.each(['--', '!!!', ' / ', '...'])(
      'AC-14: rejects the punctuation-only keyword %j',
      (bad) => {
        expect(keywordListSchema.safeParse([bad]).success).toBe(false);
        const result = watchKeywordsSchema.safeParse({ include: [bad], exclude: [] });
        expect(result.success).toBe(false);
        expect(result.error?.issues.some((issue) => issue.path[0] === 'include')).toBe(true);
      },
    );

    it.each([
      [['Engineer', ' engineer '], ['Engineer']],
      [
        ['engineer', 'ENGINEER', 'developer'],
        ['engineer', 'developer'],
      ],
      [['machine learning', 'Machine   Learning'], ['machine learning']],
    ])('AC-15: %j keeps only the first of each duplicate → %j', (input, expected) => {
      expect(keywordListSchema.parse(input)).toEqual(expected);
      expect(watchKeywordsSchema.parse({ include: input, exclude: input })).toEqual({
        include: expected,
        exclude: expected,
      });
    });
  });
});
