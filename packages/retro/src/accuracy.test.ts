/**
 * Spec: docs/specs/retro-collect-accuracy.md (AC-1 to AC-5, AC-7).
 *
 * Interfaces the implementer must provide:
 * - `PrData.runs` entries gain an optional `headSha?: string`.
 * - `summarizePr` counts a run only if its `headSha` is one of the PR's commit oids. A run
 *   with no `headSha` is not counted.
 * - `run()` requests `headSha` in the `--json` fields of `gh run list`, and writes the
 *   warnings to `stderr` (exit code stays 0):
 *     `warning: <command> returned <n> items, the limit; results may be cut off`
 *       (<command> is `pr list` or `run list`)
 *     `warning: skipped <n> runs with no headSha`
 * - Merge detection and the fix-follow-up pattern follow the spec's Behaviour section.
 */
import { describe, expect, it } from 'vitest';
import { run } from './cli.ts';
import { summarizePr, type PrData } from './collect.ts';

function pr(overrides: Partial<PrData> = {}): PrData {
  return {
    number: 1,
    title: 'feat: thing',
    url: 'https://github.com/o/r/pull/1',
    mergedAt: '2026-12-03T10:00:00Z',
    headRefName: 'conf/harness-setup',
    commits: [],
    comments: [],
    runs: [],
    ...overrides,
  };
}

const c = (oid: string, messageHeadline = `commit ${oid}`, messageBody = '') => ({
  oid,
  messageHeadline,
  messageBody,
});
const failed = (headSha?: string) => ({
  workflowName: 'CI',
  conclusion: 'failure',
  ...(headSha === undefined ? {} : { headSha }),
});

describe('retro-collect-accuracy', () => {
  it('AC-1: two PRs on the same branch each count only the runs on their own commits', () => {
    const runs = [failed('a1'), failed('a2'), failed('b1'), failed('b2')];
    const first = summarizePr(pr({ number: 2, commits: [c('a1'), c('a2')], runs }));
    const second = summarizePr(pr({ number: 4, commits: [c('b1'), c('b2')], runs }));
    expect(first.ciFailures).toBe(2);
    expect(second.ciFailures).toBe(2);
  });

  it('AC-1: a failed run whose headSha matches none of the PR commits is not counted', () => {
    const summary = summarizePr(pr({ commits: [c('a1')], runs: [failed('a1'), failed('zzz')] }));
    expect(summary.ciFailures).toBe(1);
  });

  it('AC-2: git merge headlines with no parents field are not counted as commits', () => {
    const summary = summarizePr(
      pr({
        commits: [
          c('a', "Merge branch 'main' into feat/x"),
          c('b', "Merge remote-tracking branch 'origin/main' into feat/x"),
          c('c', 'Merge pull request #3 from o/b'),
        ],
      }),
    );
    expect(summary.agentCommits).toBe(0);
    expect(summary.humanCommits).toBe(0);
  });

  it('AC-2: a headline like "Merge duplicate keyword handling" is 1 human commit', () => {
    const summary = summarizePr(pr({ commits: [c('a', 'Merge duplicate keyword handling')] }));
    expect(summary.humanCommits).toBe(1);
    expect(summary.agentCommits).toBe(0);
  });

  it('AC-2: a commit with 2 parents is a merge whatever its headline', () => {
    const summary = summarizePr(pr({ commits: [{ ...c('a', 'sync up'), parents: 2 }] }));
    expect(summary.humanCommits).toBe(0);
  });

  it.each([
    ['fix: a', true],
    ['fix(ci): b', true],
    ['Fix!: c', true],
    ['fixtures: add careers pages', false],
  ])('AC-3: title "%s" fix-follow-up is %s', (title, flagged) => {
    const flags = summarizePr(pr({ title })).flags;
    expect(flags.includes('fix-follow-up')).toBe(flagged);
  });

  describe('through the CLI', () => {
    const ARGV = ['--since', '2026-12-01', '--until', '2026-12-07'];

    function fakeGh(options: { prCount?: number; runs?: unknown[] }) {
      const calls: string[][] = [];
      const gh = async (args: string[]): Promise<string> => {
        calls.push(args);
        const [group, verb, third] = args;
        if (group === 'pr' && verb === 'list') {
          const list = Array.from({ length: options.prCount ?? 1 }, (_, i) => ({
            number: i + 1,
            title: `feat: change ${i + 1}`,
            url: `https://github.com/o/r/pull/${i + 1}`,
            mergedAt: '2026-12-03T10:00:00Z',
            headRefName: `feat/n${i + 1}`,
          }));
          return JSON.stringify(list);
        }
        if (group === 'pr' && verb === 'view') {
          return JSON.stringify({
            commits: [{ oid: `c${third}`, messageHeadline: 'feat: x', messageBody: '' }],
            comments: [],
          });
        }
        if (group === 'run' && verb === 'list') return JSON.stringify(options.runs ?? []);
        throw new Error(`unexpected gh call: ${args.join(' ')}`);
      };
      return { gh, calls };
    }

    it('AC-1: gh run list asks for headSha', async () => {
      const { gh, calls } = fakeGh({});
      await run(ARGV, gh);
      const list = calls.find((a) => a[0] === 'run' && a[1] === 'list');
      const fields = list?.[list.indexOf('--json') + 1] ?? '';
      expect(fields.split(',')).toContain('headSha');
    });

    it('AC-4: exactly 100 PRs from pr list warns on stderr and exits 0', async () => {
      const { gh } = fakeGh({ prCount: 100 });
      const result = await run(ARGV, gh);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        'warning: pr list returned 100 items, the limit; results may be cut off',
      );
    });

    it('AC-4: 99 PRs from pr list gives no warning', async () => {
      const { gh } = fakeGh({ prCount: 99 });
      const result = await run(ARGV, gh);
      expect(result.code).toBe(0);
      expect(result.stderr).not.toContain('returned');
    });

    it('AC-4: exactly 100 runs from run list warns naming run list and exits 0', async () => {
      const runs = Array.from({ length: 100 }, () => ({
        workflowName: 'CI',
        conclusion: 'success',
        headSha: 'c1',
      }));
      const { gh } = fakeGh({ runs });
      const result = await run(ARGV, gh);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain(
        'warning: run list returned 100 items, the limit; results may be cut off',
      );
    });

    it('AC-7: runs with no headSha are skipped, counted in a warning, exit 0', async () => {
      const { gh } = fakeGh({
        runs: [
          { workflowName: 'CI', conclusion: 'failure' },
          { workflowName: 'CI', conclusion: 'failure' },
          { workflowName: 'CI', conclusion: 'failure', headSha: 'c1' },
        ],
      });
      const result = await run(ARGV, gh);
      expect(result.code).toBe(0);
      expect(result.stderr).toContain('warning: skipped 2 runs with no headSha');
      const row = result.stdout.split('\n').find((l) => l.includes('[#1]')) ?? '';
      const cells = row.split('|').map((x) => x.trim());
      // ['', PR, Title, Agent, Human, Rounds, CI failures, Flags, '']
      expect(cells[6]).toBe('1');
    });

    it('AC-7: no warning when every run has a headSha', async () => {
      const { gh } = fakeGh({ runs: [failed('c1')] });
      const result = await run(ARGV, gh);
      expect(result.stderr).not.toContain('no headSha');
    });
  });
});
