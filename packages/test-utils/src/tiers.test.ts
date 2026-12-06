import { matchesGlob } from 'node:path';
import { describe, expect, it } from 'vitest';
import intConfig from '../../../vitest.int.config.ts';
import unitConfig from '../../../vitest.config.ts';

const matchesAny = (file: string, globs: readonly string[] | undefined) =>
  (globs ?? []).some((glob) => matchesGlob(file, glob));

describe('test-pyramid', () => {
  it('AC-6: pnpm test excludes *.int.test.ts and pnpm test:int runs only them', () => {
    const intFile = 'src/jobs/watch-check.int.test.ts';
    const unitFile = 'src/jobs/watch-check.test.ts';

    expect(matchesAny(intFile, unitConfig.test?.exclude)).toBe(true);
    expect(matchesAny(unitFile, unitConfig.test?.exclude)).toBe(false);

    expect(matchesAny(intFile, intConfig.test?.include)).toBe(true);
    expect(matchesAny(unitFile, intConfig.test?.include)).toBe(false);
  });

  it('AC-1: the network guard runs for the unit tier but not the integration tier', () => {
    const isGuard = (file: string) => file.endsWith('network-guard.ts');
    expect([unitConfig.test?.setupFiles].flat().some((f) => f && isGuard(f))).toBe(true);
    expect([intConfig.test?.setupFiles].flat().some((f) => f && isGuard(f))).toBe(false);
  });
});
