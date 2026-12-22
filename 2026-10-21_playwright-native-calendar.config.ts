import { defineConfig } from '@playwright/test';
import base from './2026-10-20_playwright-offline-export.config';

// Keep prior offline evidence intact while repeating the real form/PDF/backup journey.
export default defineConfig({
  ...base,
  outputDir: 'test-results/2026-10-21_calendar-repair',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report/2026-10-21_calendar-repair', open: 'never' }],
  ],
});
