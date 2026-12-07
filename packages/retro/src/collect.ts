export interface PrCommit {
  oid: string;
  messageHeadline: string;
  messageBody: string;
  /** Parent count. `gh pr view` doesn't report it, so the CLI passes 1 unless it knows better. */
  parents: number;
}

export interface PrData {
  number: number;
  title: string;
  url: string;
  mergedAt: string;
  headRefName: string;
  commits: PrCommit[];
  comments: { author: string; body: string }[];
  runs: { workflowName: string; conclusion: string }[];
}

export type Flag =
  'human-commits' | 'blocking-review' | 'ci-failures' | 'fix-follow-up' | 'limit-hit';

export interface PrSummary {
  number: number;
  title: string;
  url: string;
  agentCommits: number;
  humanCommits: number;
  reviewRounds: number;
  blockingRounds: number;
  ciFailures: number;
  flags: Flag[];
}

const REVIEW_BOT = 'github-actions';
const normalizeLogin = (login: string): string => login.replace(/\[bot\]$/, '');
const CI_WORKFLOWS = new Set(['CI', 'PR review']);

/** A merge commit has 2 or more parents, or (when the parent count is unknown) a "Merge " headline. */
function isMerge(commit: PrCommit): boolean {
  return commit.parents >= 2 || commit.messageHeadline.startsWith('Merge ');
}

export function summarizePr(pr: PrData): PrSummary {
  const commits = pr.commits.filter((c) => !isMerge(c));
  const agentCommits = commits.filter((c) =>
    /co-authored-by:\s*claude/i.test(c.messageBody),
  ).length;
  const humanCommits = commits.length - agentCommits;

  const rounds = pr.comments.filter(
    (c) => normalizeLogin(c.author) === REVIEW_BOT && c.body.startsWith('## Review:'),
  );
  const blockingRounds = rounds.filter((c) =>
    c.body.toLowerCase().includes('**verdict:** changes requested'),
  ).length;

  const ciFailures = pr.runs.filter(
    (r) => r.conclusion === 'failure' && CI_WORKFLOWS.has(r.workflowName),
  ).length;

  const flags: Flag[] = [];
  if (humanCommits > 0) flags.push('human-commits');
  if (blockingRounds > 0) flags.push('blocking-review');
  if (ciFailures > 0) flags.push('ci-failures');
  if (pr.title.toLowerCase().startsWith('fix')) flags.push('fix-follow-up');
  if (blockingRounds >= 2 || ciFailures >= 2) flags.push('limit-hit');

  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    agentCommits,
    humanCommits,
    reviewRounds: rounds.length,
    blockingRounds,
    ciFailures,
    flags,
  };
}

// Escape backslashes first, so a title's own `\|` can't end the cell.
const cell = (text: string): string =>
  text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ');

export function renderSummary(prs: PrSummary[], range: { since: string; until: string }): string {
  const flagged = prs.filter((p) => p.flags.length > 0);
  const sorted = [...flagged, ...prs.filter((p) => p.flags.length === 0)];
  const lines = [
    `${prs.length} merged PR${prs.length === 1 ? '' : 's'} from ${range.since} to ${range.until}, ${flagged.length} flagged.`,
    '',
    '| PR | Title | Agent commits | Human commits | Review rounds (blocking) | CI failures | Flags |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...sorted.map(
      (p) =>
        `| [#${p.number}](${p.url}) | ${cell(p.title)} | ${p.agentCommits} | ${p.humanCommits} | ${p.reviewRounds} (${p.blockingRounds}) | ${p.ciFailures} | ${p.flags.join(', ')} |`,
    ),
  ];
  return `${lines.join('\n')}\n`;
}
