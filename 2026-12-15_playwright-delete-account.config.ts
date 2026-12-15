import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e-offline',
  testMatch: /2026-12-15_delete-account[.]spec[.]ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: 'list',
  outputDir: 'test-results/2026-12-15_delete-account',
  use: {
    serviceWorkers: 'block',
    actionTimeout: 15_000,
    ...devices['Desktop Chrome'],
    channel: 'chrome',
  },
});
