import type { Posting } from '@job-alerts/shared';
import { load, type CheerioAPI } from 'cheerio';
import { baseUrl, toPostings, type RawPosting } from './normalise.ts';

/**
 * Reads schema.org `JobPosting` nodes from every JSON-LD block, in page order.
 * `dropParams` comes from the host's CSS rule, if any, so keys match the css-selectors strategy.
 */
export function extractSchemaOrg(
  $: CheerioAPI,
  pageUrl: string,
  dropParams: readonly string[] = [],
): Posting[] {
  const raw: RawPosting[] = [];
  $('script[type="application/ld+json"]').each((_index, element) => {
    let data: unknown;
    try {
      data = JSON.parse($(element).text());
    } catch {
      return; // A malformed block is skipped; the others are still read.
    }
    collect(data, raw);
  });
  return toPostings(raw, baseUrl($, pageUrl), dropParams);
}

function collect(data: unknown, out: RawPosting[]): void {
  if (Array.isArray(data)) {
    for (const node of data) collect(node, out);
    return;
  }
  if (!isRecord(data)) return;
  if (isJobPosting(data['@type'])) {
    out.push({ title: decodeEntities(asString(data.title)), href: asString(data.url) });
  }
  if (Array.isArray(data['@graph'])) collect(data['@graph'], out);
}

function isJobPosting(type: unknown): boolean {
  return type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** JSON-LD strings may still hold HTML entities (`&amp;`); decode them as text, never as markup. */
function decodeEntities(value: string | undefined): string | undefined {
  if (value === undefined || !value.includes('&')) return value;
  return load(value.replaceAll('<', '&lt;'), null, false).root().text();
}
