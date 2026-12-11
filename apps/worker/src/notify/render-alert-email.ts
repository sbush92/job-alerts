// Alert email rendering (docs/specs/alert-email.md, AC-1 to AC-7).

export type AlertEmailInput = {
  watch: { id: string; url: string };
  postings: Array<{ title: string; url: string; matchedKeywords: string[] }>;
  unsubscribeUrl: string;
};

export type RenderedEmail = { subject: string; text: string; html: string };

const MAX_SUBJECT_LENGTH = 120;

export function renderAlertEmail(input: AlertEmailInput): RenderedEmail {
  const { watch, postings, unsubscribeUrl } = input;
  return {
    subject: subjectFor(watch.url, postings),
    text: textBody(input),
    html: htmlBody(watch.url, postings, unsubscribeUrl),
  };
}

function subjectFor(watchUrl: string, postings: AlertEmailInput['postings']): string {
  const [only] = postings;
  const subject =
    postings.length === 1 && only
      ? `1 new job: ${only.title}`
      : `${postings.length} new jobs at ${hostOf(watchUrl)}`;
  return truncate(subject, MAX_SUBJECT_LENGTH);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Cuts to at most `max` characters (code points), ending with `…` when cut. */
function truncate(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return `${chars.slice(0, max - 1).join('')}…`;
}

function matchedLine(keywords: string[]): string | undefined {
  return keywords.length > 0 ? `Matched: ${keywords.join(', ')}` : undefined;
}

function textBody({ watch, postings, unsubscribeUrl }: AlertEmailInput): string {
  const entries = postings.map((p) =>
    [p.title, p.url, matchedLine(p.matchedKeywords)]
      .filter((line) => line !== undefined)
      .join('\n'),
  );
  return [
    ...entries,
    `Watched page: ${watch.url}`,
    `Unsubscribe from this watch: ${unsubscribeUrl}`,
  ].join('\n\n');
}

function htmlBody(
  watchUrl: string,
  postings: AlertEmailInput['postings'],
  unsubscribeUrl: string,
): string {
  const entries = postings.map((p) => {
    const matched = matchedLine(p.matchedKeywords);
    return [
      '<li>',
      `<p><strong>${escapeHtml(p.title)}</strong></p>`,
      `<p>${link(p.url)}</p>`,
      matched === undefined ? '' : `<p>${escapeHtml(matched)}</p>`,
      '</li>',
    ].join('');
  });
  return [
    '<!DOCTYPE html>',
    '<html><body>',
    `<ul>${entries.join('')}</ul>`,
    `<p>Watched page: ${link(watchUrl)}</p>`,
    `<p>${link(unsubscribeUrl, 'Unsubscribe from this watch')}: ${escapeHtml(unsubscribeUrl)}</p>`,
    '</body></html>',
  ].join('\n');
}

/** An `<a>` for http(s) URLs only; any other URL is shown as escaped text. */
function link(url: string, label: string = url): string {
  if (!isHttpUrl(url)) return escapeHtml(label);
  return `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
}

function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
