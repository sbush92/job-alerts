import { z } from 'zod';

// Posting contract and stable posting key (docs/specs/posting-extraction.md).

const httpUrl = z.url({ protocol: /^https?$/ });

export const postingSchema = z.strictObject({
  key: z.string().min(1),
  title: z.string().min(1),
  url: httpUrl,
});

export type Posting = z.infer<typeof postingSchema>;

/**
 * Normalises a posting URL into a stable key: lowercases scheme and host (via URL),
 * drops the fragment, the default port and utm_* parameters, sorts the remaining
 * query parameters and strips one trailing slash from a non-root path.
 * The title is never part of the key (spec Decision 3).
 */
export function postingKey(url: string): string {
  const parsed = new URL(url);
  parsed.hash = '';

  const params = [...parsed.searchParams].filter(([name]) => !name.startsWith('utm_'));
  params.sort(([aName, aValue], [bName, bValue]) =>
    aName === bName ? compare(aValue, bValue) : compare(aName, bName),
  );
  parsed.search = new URLSearchParams(params).toString();

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.slice(0, -1);
  }

  return parsed.href;
}

function compare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}
