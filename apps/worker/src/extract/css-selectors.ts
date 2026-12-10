import type { Posting } from '@job-alerts/shared';
import type { CheerioAPI } from 'cheerio';
import { baseUrl, toPostings, type RawPosting } from './normalise.ts';
import type { SelectorRule } from './rules.ts';

export type CssResult = { ok: true; postings: Posting[] } | { ok: false; message: string };

/** Applies a site's rule. A `list` selector that matches nothing means the layout changed. */
export function extractCss($: CheerioAPI, pageUrl: string, rule: SelectorRule): CssResult {
  const list = $(rule.list);
  if (list.length === 0) {
    return {
      ok: false,
      message: `CSS rule for ${rule.host}: list selector "${rule.list}" matched nothing`,
    };
  }
  const raw: RawPosting[] = list
    .find(rule.item)
    .toArray()
    .map((item) => {
      const $item = $(item);
      return {
        title: $item.find(rule.title).first().text(),
        href: $item.find(rule.link).first().attr('href'),
      };
    });
  return { ok: true, postings: toPostings(raw, baseUrl($, pageUrl), rule.dropParams) };
}
