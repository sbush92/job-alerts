// CSS-selector rules, one per site, matched by exact hostname (posting-extraction Decision 1).
// Add a rule with the `add-extractor` skill: fixture first, failing test, then the rule.

export interface SelectorRule {
  /** Exact hostname of the careers page, e.g. `www.example.org`. */
  host: string;
  /** The container of the job list. Matching nothing means the layout changed. */
  list: string;
  /** One element per job, inside `list`. */
  item: string;
  /** The job title, inside `item`. */
  title: string;
  /** The link to the job (`href`), inside `item`. */
  link: string;
  /** Extra query parameters left out of the posting key (Decision 3), e.g. session IDs. */
  dropParams?: string[];
}

export const rules: SelectorRule[] = [
  // Fixture rule: synthetic-css-job-list and synthetic-css-layout-changed.
  {
    host: 'www.example.org',
    list: 'ul.jobs',
    item: 'li.job-card',
    title: '.job-card__title',
    link: 'a.job-card__link',
  },
  // Fixture rule: synthetic-empty-careers.
  {
    host: 'careers.example.net',
    list: 'ul.jobs',
    item: 'li.job-card',
    title: '.job-card__title',
    link: 'a.job-card__link',
  },
];

export function findRule(
  hostname: string,
  ruleList: readonly SelectorRule[] = rules,
): SelectorRule | undefined {
  return ruleList.find((rule) => rule.host === hostname);
}
