import { z } from 'zod';

// Keyword matching rules (docs/specs/keyword-matching.md).

// A token is a run of letters, marks and digits. A token that starts with a letter keeps
// a trailing `+` or `#` run that ends it, so `c++`, `c#` and `f#` stay whole words (Decision 3),
// while `Java+Kotlin` and `Engineer#2` still split into separate words.
// Every other character is a separator.
const TOKEN = /\p{L}[\p{L}\p{M}\p{N}]*(?:[+#]+(?![\p{L}\p{M}\p{N}+#]))?|[\p{L}\p{M}\p{N}]+/gu;

/** NFKC, locale-independent lower case, then split into words (rule 1). */
function tokenize(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(TOKEN) ?? [];
}

/** True when `needle` appears in `haystack` as whole, consecutive words (rule 2). */
function containsWords(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    if (needle.every((word, i) => haystack[start + i] === word)) return true;
  }
  return false;
}

const keywordSchema = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .refine((keyword) => tokenize(keyword).length > 0, {
    message: 'Keyword must contain a letter or digit',
  });

/** Up to 20 trimmed keywords of 1 to 50 characters; duplicates after normalisation keep the first. */
export const keywordListSchema = z
  .array(keywordSchema)
  .max(20)
  .transform((keywords) => {
    const seen = new Set<string>();
    return keywords.filter((keyword) => {
      const key = tokenize(keyword).join(' ');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });

export const watchKeywordsSchema = z.object({
  include: keywordListSchema,
  exclude: keywordListSchema,
});

export type WatchKeywords = z.infer<typeof watchKeywordsSchema>;

export type MatchResult = { matches: boolean; matchedKeywords: string[] };

/**
 * Says whether a posting title matches a watch's keywords: any include keyword is enough,
 * an empty include list matches everything, and any exclude match wins (rules 3 to 5).
 */
export function matchPosting(
  posting: { title: string },
  keywords: { include: string[]; exclude: string[] },
): MatchResult {
  const title = tokenize(posting.title);
  const hits = (keyword: string) => containsWords(title, tokenize(keyword));

  if (keywords.exclude.some(hits)) return { matches: false, matchedKeywords: [] };

  const matchedKeywords = keywords.include.filter(hits);
  const matches = keywords.include.length === 0 || matchedKeywords.length > 0;
  return { matches, matchedKeywords: matches ? matchedKeywords : [] };
}
