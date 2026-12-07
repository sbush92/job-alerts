/**
 * Spec: docs/specs/learning-loop.md (AC-1 to AC-5).
 *
 * Interfaces the implementer must provide (new dev-only package `@job-alerts/retro`, private;
 * it needs a package.json with a `typecheck` script and a `retro:collect` script, and the root
 * package.json needs `retro:collect` too. Vitest discovers the package automatically once it
 * has a package.json):
 *
 * `src/collect.ts` (pure):
 *   type PrData = { number, title, url, mergedAt, headRefName,
 *     commits: { oid, messageHeadline, messageBody, parents: number }[],   // parents = count
 *     comments: { author: string, body: string }[],
 *     runs: { workflowName: string, conclusion: string }[] }
 *   summarizePr(pr: PrData): PrSummary = { number, title, url, agentCommits, humanCommits,
 *     reviewRounds, blockingRounds, ciFailures, flags: string[] }
 *   flags: 'human-commits' | 'blocking-review' | 'ci-failures' | 'fix-follow-up' | 'limit-hit'
 *   renderSummary(prs: PrSummary[], range: { since, until }): string
 *     markdown: a totals line (contains the PR count and the word "PR"), then a table with one row
 *     per PR; flagged PRs first.
 *   Agent commit = messageBody contains `Co-Authored-By: Claude`; commits with parents >= 2 are ignored.
 *   Review round = comment by `github-actions[bot]` whose body starts with `## Review:`;
 *   blocking = body contains `**Verdict:** changes requested` (case-insensitive).
 *   CI failure = run with conclusion `failure` from workflow `CI` or `PR review` only.
 *   fix-follow-up = title starts with `fix`. limit-hit = blockingRounds >= 2 or ciFailures >= 2.
 *
 * `src/cli.ts`:
 *   run(argv: string[], gh: (args: string[]) => Promise<string>): Promise<{ code, stdout, stderr }>
 *   argv = `--since YYYY-MM-DD [--until YYYY-MM-DD]`. `gh` receives the args after the `gh` binary,
 *   e.g. ['pr', 'list', '--state', 'merged', '--search', 'merged:2026-12-01..2026-12-07', '--json', ...],
 *   ['pr', 'view', '41', '--json', 'commits,comments'], ['run', 'list', '--branch', '<head>', '--json', ...].
 *   gh JSON shapes: pr list = [{ number, title, url, mergedAt, headRefName }];
 *   pr view = { commits: [{ oid, messageHeadline, messageBody }], comments: [{ author: { login }, body }] }
 *   (a commit without a `parents` field counts as a non-merge commit);
 *   run list = [{ workflowName, conclusion }].
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run } from './cli.ts';
import { renderSummary, summarizePr, type PrData } from './collect.ts';

const AGENT = 'Co-Authored-By: Claude Sonnet <noreply@anthropic.com>';
const bot = 'github-actions[bot]';

function pr(overrides: Partial<PrData> = {}): PrData {
  return {
    number: 1,
    title: 'feat: thing',
    url: 'https://github.com/o/r/pull/1',
    mergedAt: '2026-12-03T10:00:00Z',
    headRefName: 'feat/thing',
    commits: [],
    comments: [],
    runs: [],
    ...overrides,
  };
}

const commit = (oid: string, messageBody: string, parents = 1) => ({
  oid,
  messageHeadline: `commit ${oid}`,
  messageBody,
  parents,
});

describe('learning-loop', () => {
  it('AC-1: counts 2 agent commits and 1 human commit, ignores merges, flags the PR', () => {
    const summary = summarizePr(
      pr({
        commits: [
          commit('a', AGENT),
          commit('b', `body\n\n${AGENT}`),
          commit('c', 'done by hand'),
          commit('d', '', 2),
        ],
      }),
    );
    expect(summary.agentCommits).toBe(2);
    expect(summary.humanCommits).toBe(1);
    expect(summary.flags).toContain('human-commits');
  });

  it('AC-1: the Claude trailer is matched case-insensitively', () => {
    const summary = summarizePr(
      pr({ commits: [commit('a', 'Co-authored-by: Claude Sonnet <noreply@anthropic.com>')] }),
    );
    expect(summary.agentCommits).toBe(1);
    expect(summary.humanCommits).toBe(0);
  });

  it('AC-2: a review comment by github-actions (no [bot] suffix) counts as a round', () => {
    const summary = summarizePr(
      pr({
        comments: [
          { author: 'github-actions', body: '## Review: x\n\n**Verdict:** changes requested' },
        ],
      }),
    );
    expect(summary.reviewRounds).toBe(1);
    expect(summary.blockingRounds).toBe(1);
  });

  it('AC-2: 3 review rounds, 2 blocking, limit-hit; human comments are not rounds', () => {
    const summary = summarizePr(
      pr({
        comments: [
          { author: bot, body: '## Review: round 1\n\n**Verdict:** approve' },
          { author: bot, body: '## Review: round 2\n\n**Verdict:** Changes requested' },
          { author: bot, body: '## Review: round 3\n\n**Verdict:** changes requested' },
          { author: 'sbush92', body: '## Review: my own notes\n\n**Verdict:** changes requested' },
        ],
      }),
    );
    expect(summary.reviewRounds).toBe(3);
    expect(summary.blockingRounds).toBe(2);
    expect(summary.flags).toContain('blocking-review');
    expect(summary.flags).toContain('limit-hit');
  });

  it('AC-3: counts failed CI and PR review runs only, 2 failures is limit-hit', () => {
    const summary = summarizePr(
      pr({
        commits: [commit('a', AGENT)],
        runs: [
          { workflowName: 'CI', conclusion: 'failure', headSha: 'a' },
          { workflowName: 'PR review', conclusion: 'failure', headSha: 'a' },
          { workflowName: 'CI', conclusion: 'success', headSha: 'a' },
          { workflowName: 'CodeQL', conclusion: 'failure', headSha: 'a' },
        ],
      }),
    );
    expect(summary.ciFailures).toBe(2);
    expect(summary.flags).toContain('ci-failures');
    expect(summary.flags).toContain('limit-hit');
  });

  it('AC-3: a single CI failure is flagged but is not a limit hit', () => {
    const summary = summarizePr(
      pr({
        commits: [commit('a', AGENT)],
        runs: [{ workflowName: 'CI', conclusion: 'failure', headSha: 'a' }],
      }),
    );
    expect(summary.ciFailures).toBe(1);
    expect(summary.flags).toContain('ci-failures');
    expect(summary.flags).not.toContain('limit-hit');
  });

  it('AC-4: a clean PR has no flags', () => {
    const summary = summarizePr(
      pr({
        commits: [commit('a', AGENT)],
        comments: [{ author: bot, body: '## Review: ok\n\n**Verdict:** approve' }],
        runs: [{ workflowName: 'CI', conclusion: 'success', headSha: 'a' }],
      }),
    );
    expect(summary.flags).toEqual([]);
  });

  it('AC-4: a PR titled fix… is flagged as a fix follow-up', () => {
    const summary = summarizePr(
      pr({ title: 'fix: stop-check tests', commits: [commit('a', AGENT)] }),
    );
    expect(summary.flags).toContain('fix-follow-up');
  });

  it('AC-4: markdown has a totals line and both rows, flagged PR first', () => {
    const clean = summarizePr(
      pr({ number: 10, title: 'feat: clean one', commits: [commit('a', AGENT)] }),
    );
    const flagged = summarizePr(
      pr({
        number: 11,
        title: 'feat: flagged one',
        commits: [commit('b', AGENT), commit('c', 'by hand')],
      }),
    );
    const md = renderSummary([clean, flagged], { since: '2026-12-01', until: '2026-12-07' });
    const firstLine = md.split('\n').find((l) => l.trim() !== '') ?? '';
    expect(firstLine).toMatch(/\b2\b/);
    expect(firstLine).toMatch(/PR/);
    expect(md).toContain('feat: clean one');
    expect(md).toContain('feat: flagged one');
    expect(md.indexOf('feat: flagged one')).toBeLessThan(md.indexOf('feat: clean one'));
    expect(md).toContain('human-commits');
  });

  it('AC-4: a title with backslashes and pipes stays in one table cell', () => {
    const summary = summarizePr(pr({ number: 12, title: 'feat: a\\|b \\ c | d\\' }));
    const md = renderSummary([summary], { since: '2026-12-01', until: '2026-12-07' });
    const row = md.split('\n').find((l) => l.includes('[#12]')) ?? '';
    // Unescaped pipes are the cell borders: a row with 7 columns has 8.
    const borders = row.match(/(?<!\\)(?:\\\\)*\|/g) ?? [];
    expect(borders).toHaveLength(8);
    expect(row).toContain('feat: a\\\\\\|b \\\\ c \\| d\\\\');
  });

  describe('cli', () => {
    const fixture = (name: string): string =>
      readFileSync(join(import.meta.dirname, '../test-fixtures', name), 'utf8');

    function fakeGh(): { gh: (args: string[]) => Promise<string>; calls: string[][] } {
      const calls: string[][] = [];
      const gh = async (args: string[]): Promise<string> => {
        calls.push(args);
        const [group, verb, third] = args;
        if (group === 'pr' && verb === 'list') return fixture('pr-list.json');
        if (group === 'pr' && verb === 'view') return fixture(`pr-view-${third}.json`);
        if (group === 'run' && verb === 'list') {
          const branch = args[args.indexOf('--branch') + 1];
          return fixture(branch === 'fix/hook' ? 'runs-fix-hook.json' : 'runs-feat-clean.json');
        }
        throw new Error(`unexpected gh call: ${args.join(' ')}`);
      };
      return { gh, calls };
    }

    it('AC-5: lists merged PRs for the date range, reads only, and prints the summary', async () => {
      const { gh, calls } = fakeGh();
      const result = await run(['--since', '2026-12-01', '--until', '2026-12-07'], gh);
      expect(result.code).toBe(0);
      const list = calls.find((c) => c[0] === 'pr' && c[1] === 'list');
      expect(list?.join(' ')).toContain('merged:2026-12-01..2026-12-07');
      const writes = new Set(['comment', 'create', 'edit', 'merge', '-X', '--method']);
      for (const call of calls) {
        for (const arg of call) expect(writes.has(arg), call.join(' ')).toBe(false);
      }
      expect(result.stdout).toContain('feat: clean change');
      expect(result.stdout).toContain('fix: repair hook');
      expect(result.stdout.indexOf('fix: repair hook')).toBeLessThan(
        result.stdout.indexOf('feat: clean change'),
      );
    });

    const rowFor = (stdout: string, title: string): string =>
      stdout.split('\n').find((l) => l.startsWith('|') && l.includes(title)) ?? '';

    it('AC-1: through the CLI, a merge commit with no parents field is not a human commit', async () => {
      const { gh } = fakeGh();
      const result = await run(['--since', '2026-12-01', '--until', '2026-12-07'], gh);
      expect(rowFor(result.stdout, 'feat: clean change')).not.toContain('human-commits');
      expect(rowFor(result.stdout, 'fix: repair hook')).toContain('human-commits');
    });

    it('AC-2: through the CLI, a github-actions review comment counts as a blocking round', async () => {
      const { gh } = fakeGh();
      const result = await run(['--since', '2026-12-01', '--until', '2026-12-07'], gh);
      expect(rowFor(result.stdout, 'fix: repair hook')).toContain('blocking-review');
      expect(rowFor(result.stdout, 'feat: clean change')).not.toContain('blocking-review');
    });

    describe('default range', () => {
      afterEach(() => vi.useRealTimers());

      it('AC-5: with no dates, the range is the 7 days before today, today excluded', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-07T09:30:00Z'));
        const { gh, calls } = fakeGh();
        const result = await run([], gh);
        expect(result.code).toBe(0);
        const list = calls.find((c) => c[0] === 'pr' && c[1] === 'list');
        expect(list?.join(' ')).toContain('merged:2026-11-30..2026-12-06');
      });
    });

    it.each([
      ['not a date', ['--since', 'yesterday']],
      ['impossible date', ['--since', '2026-13-45']],
      ['bad until', ['--since', '2026-12-01', '--until', '12/07/2026']],
    ])('AC-5: invalid input (%s) exits 2 with a message and calls no gh', async (_name, argv) => {
      const { gh, calls } = fakeGh();
      const result = await run(argv, gh);
      expect(result.code).toBe(2);
      expect(result.stderr.trim().length).toBeGreaterThan(0);
      expect(calls).toEqual([]);
    });
  });
});
