import { defineConfig, devices } from '@playwright/test';

// End-to-end tier: `pnpm test:e2e`. See docs/testing.md.
// Focused flows only (sign-in, add watch, pause/delete), against a local web app
// with the API mocked or seeded. Not part of `pnpm check` or CI until the first
// web flow (auth-magic-link) adds a `webServer` entry here and a CI job.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile-chromium',
      use: { ...devices['Pixel 7'] },
    },
  ],
});
