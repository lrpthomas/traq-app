/**
 * Isolated Playwright config: 2026-10-20 offline-first export E2E.
 *
 * - No dev server and no Next middleware: the spec serves a prebuilt static
 *   export on an ephemeral 127.0.0.1 port (see e2e-offline/2026-10-20_static-server.ts).
 * - Chromium only, one worker, service workers blocked, every non-loopback
 *   request aborted inside the spec.
 * - Runs signed-out; there is no session, no auth bypass and no account.
 *
 * Uses the existing out/ static export, with all external traffic blocked.
 * Run:
 *   npx playwright test -c 2026-10-20_playwright-offline-export.config.ts
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e-offline',
  testMatch: /2026-10-20_.*[.]spec[.]ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 240_000,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report/2026-10-20_offline-export', open: 'never' }],
  ],
  outputDir: 'test-results/2026-10-20_offline-export',
  use: {
    serviceWorkers: 'block',
    acceptDownloads: true,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], channel: 'chrome' } }],
});
