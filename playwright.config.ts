import { defineConfig, devices } from '@playwright/test';

// End-to-end tier: `pnpm test:e2e`. See docs/testing.md.
// Focused flows only (sign-in, add watch, pause/delete), against a local web app
// with the API mocked or seeded. Not part of `pnpm check`. CI runs it in the `e2e` job
// (`.github/workflows/ci.yml`); the first web flow (auth-magic-link) adds a `webServer` entry here.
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
