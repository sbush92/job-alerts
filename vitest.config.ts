import { defineConfig } from 'vitest/config';

// Each workspace package with a vitest config (or test files) becomes its own project.
export default defineConfig({
  test: {
    projects: ['apps/*', 'packages/*'],
  },
});
