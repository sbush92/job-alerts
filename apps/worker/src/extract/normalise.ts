import { postingKey, postingSchema, type Posting } from '@job-alerts/shared';
import type { CheerioAPI } from 'cheerio';

/** A posting as a strategy found it, before normalising. */
export interface RawPosting {
  title: string | undefined;
  href: string | undefined;
}

/** Collapses runs of whitespace (including line breaks) to one space and trims. */
export function cleanTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
}

/** The URL relative links resolve against: the page's `<base href>` when present, else the page URL. */
export function baseUrl($: CheerioAPI, pageUrl: string): string {
  const href = $('base[href]').first().attr('href')?.trim();
  if (!href) return pageUrl;
  try {
    return new URL(href, pageUrl).href;
  } catch {
    return pageUrl;
  }
}

/** Resolves `href` to an absolute http(s) URL, or undefined for a missing, empty or non-http link. */
export function resolveUrl(href: string | undefined, base: string): string | undefined {
  const trimmed = href?.trim();
  if (!trimmed) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed, base);
  } catch {
    return undefined;
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
}

function keyFor(url: string, dropParams: readonly string[]): string {
  if (dropParams.length === 0) return postingKey(url);
  const stripped = new URL(url);
  for (const name of dropParams) stripped.searchParams.delete(name);
  return postingKey(stripped.href);
}

/**
 * Turns raw postings into valid `Posting`s, in order: drops items with no usable link
 * or an empty title, keys each by its URL (minus `dropParams`), keeps the first of each key.
 */
export function toPostings(
  raw: readonly RawPosting[],
  base: string,
  dropParams: readonly string[] = [],
): Posting[] {
  const seen = new Set<string>();
  const postings: Posting[] = [];
  for (const item of raw) {
    const title = cleanTitle(item.title ?? '');
    const url = resolveUrl(item.href, base);
    if (!title || !url) continue;
    const key = keyFor(url, dropParams);
    if (seen.has(key)) continue;
    const parsed = postingSchema.safeParse({ key, title, url });
    if (!parsed.success) continue;
    seen.add(key);
    postings.push(parsed.data);
  }
  return postings;
}
