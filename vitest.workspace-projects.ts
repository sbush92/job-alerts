import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestProjectInlineConfiguration } from 'vitest/config';

const repoRoot = import.meta.dirname;

/**
 * One Vitest project per workspace package under apps/* and packages/*, found
 * automatically. Each project inherits the root config that uses it
 * (`extends: true`). Glob-string projects would not inherit it.
 */
export function workspaceProjects(): TestProjectInlineConfiguration[] {
  return ['apps', 'packages'].flatMap((group) => {
    const groupDir = join(repoRoot, group);
    if (!existsSync(groupDir)) return [];
    return readdirSync(groupDir, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && existsSync(join(groupDir, entry.name, 'package.json')),
      )
      .map((entry) => ({
        extends: true,
        test: { name: entry.name, root: join(groupDir, entry.name) },
      }));
  });
}

export const networkGuard = join(repoRoot, 'packages/test-utils/src/network-guard.ts');
