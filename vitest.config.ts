import { defineConfig } from 'vitest/config';
import { networkGuard, workspaceProjects } from './vitest.workspace-projects.ts';

// Unit and fixture tiers: `pnpm test`. See docs/testing.md.
export default defineConfig({
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.int.test.ts'],
    setupFiles: [networkGuard],
    projects: workspaceProjects(),
  },
});
