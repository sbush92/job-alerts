import { join } from 'node:path';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

const repoRoot = join(import.meta.dirname, '../../..');

describe('monorepo-bootstrap', () => {
  let eslint: ESLint;
  beforeAll(() => {
    eslint = new ESLint({ cwd: repoRoot });
  });

  async function lint(filePath: string, source: string) {
    const [result] = await eslint.lintText(source, { filePath: join(repoRoot, filePath) });
    return (result?.messages ?? []).filter((m) => m.ruleId !== null);
  }

  /** Dependency-rule violations only; other rules the in-memory snippets trip are ignored. */
  async function ruleIds(filePath: string, source: string) {
    const messages = await lint(filePath, source);
    return messages.filter((m) => m.ruleId?.startsWith('no-restricted-')).map((m) => m.ruleId);
  }

  describe('reported', () => {
    const imports = 'no-restricted-imports';
    const properties = 'no-restricted-properties';
    const globals = 'no-restricted-globals';
    it.each([
      [
        'apps/worker/src/x.ts',
        "import { x } from '@job-alerts/api';\nexport const y = x;\n",
        imports,
      ],
      [
        'apps/worker/src/x.ts',
        "import { x } from '../../api/src/y.ts';\nexport const y = x;\n",
        imports,
      ],
      [
        'packages/shared/src/x.ts',
        "import { readFileSync } from 'node:fs';\nexport const y = readFileSync;\n",
        imports,
      ],
      [
        'packages/shared/src/x.ts',
        "import { readFileSync } from 'fs';\nexport const y = readFileSync;\n",
        imports,
      ],
      ['packages/shared/src/x.ts', 'export const y = process.cwd();\n', globals],
      ['packages/db/src/x.ts', 'export const y = process.env.X;\n', properties],
      [
        'packages/db/src/x.ts',
        "import { env } from 'node:process';\nexport const y = env.X;\n",
        imports,
      ],
      [
        'packages/db/src/x.ts',
        "import { w } from '@job-alerts/worker';\nexport const y = w;\n",
        imports,
      ],
      [
        'apps/worker/src/x.ts',
        "import { t } from '@job-alerts/test-utils';\nexport const y = t;\n",
        imports,
      ],
      [
        'packages/shared/src/x.ts',
        "import { d } from '../../db/src/index.ts';\nexport const y = d;\n",
        imports,
      ],
      [
        'apps/worker/src/x.ts',
        "import { t } from '../../../packages/test-utils/src/index.ts';\nexport const y = t;\n",
        imports,
      ],
      ['apps/worker/x.ts', "import { y } from '../api/src/y.ts';\nexport const z = y;\n", imports],
    ])('AC-9: %s: %s', async (filePath, source, rule) => {
      const ids = await ruleIds(filePath, source);
      expect(ids.length).toBeGreaterThan(0);
      expect(new Set(ids)).toEqual(new Set([rule]));
    });

    it('AC-9: globalThis.process.env in a package is reported by a no-restricted rule', async () => {
      const ids = await ruleIds(
        'packages/db/src/x.ts',
        'export const y = globalThis.process.env.X;\n',
      );
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.every((id) => id?.startsWith('no-restricted-'))).toBe(true);
    });

    it('AC-9: a file hit by two rules reports both', async () => {
      const source =
        "import { readFileSync } from 'node:fs';\nimport { t } from '@job-alerts/test-utils';\nexport const y = [readFileSync, t];\n";
      const messages = await lint('packages/shared/src/x.ts', source);
      const restricted = messages.filter((m) => m.ruleId === 'no-restricted-imports');
      const text = restricted.map((m) => m.message).join('\n');
      expect(text).toMatch(/node:fs|node:|built-?in/i);
      expect(text).toMatch(/test-utils|test files|@job-alerts/i);
      expect(restricted.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('not reported', () => {
    it.each([
      ['apps/worker/src/env.ts', 'export const y = process.env.X;\n'],
      ['packages/db/src/bin/x.ts', 'export const y = process.env.X;\n'],
      ['packages/db/src/bin/migrate.ts', 'export const y = process.env.DATABASE_URL;\n'],
      ['apps/worker/src/x.ts', "import { z } from '@job-alerts/shared';\nexport const y = z;\n"],
      [
        'apps/worker/src/x.test.ts',
        "import { t } from '@job-alerts/test-utils';\nexport const y = t;\n",
      ],
    ])('AC-9: %s is clean: %s', async (filePath, source) => {
      expect(await ruleIds(filePath, source)).toEqual([]);
    });
  });
});
