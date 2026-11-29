'use strict';

const { defineConfig, devices } = require('@playwright/test');

// The dashboard is served by compose (`--profile frontend`) at :8080 and proxies
// /api, /health and /metrics to the NGINX edge. CI brings the stack up first;
// locally run `docker compose --profile frontend up -d --wait` before the suite.
module.exports = defineConfig({
  testDir: './frontend/e2e',
  // The tests create products in the shared compose database.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:8080',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
