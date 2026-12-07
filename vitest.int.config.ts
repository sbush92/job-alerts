import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { workspaceProjects } from './vitest.workspace-projects.ts';

// Integration tier: `pnpm test:int`, against local Postgres and Redis. See docs/testing.md.
// No network guard: these tests connect to local services.
export default defineConfig({
  test: {
    globalSetup: [join(import.meta.dirname, 'vitest.int.setup.ts')],
    include: ['**/*.int.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    projects: workspaceProjects(),
  },
});
