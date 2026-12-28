import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5178',
    trace: 'retain-on-failure',
    // global-setup.ts registers the first (admin) user on the fresh e2e DB and
    // saves an authenticated session here, so every test runs signed in.
    storageState: 'tests/e2e/.auth/user.json',
  },
  projects: [
    {
      // Use the system Google Chrome (no browser download required on this machine).
      name: 'chrome',
      use: { ...devices['Desktop Chrome'], channel: 'chrome' },
    },
  ],
  webServer: {
    // Cleanup MUST happen before the server process starts: Playwright launches
    // the webServer before globalSetup, so a setup-time rm would unlink the DB
    // the live server has open (deleted inode → no app.db on disk afterwards).
    command: 'rm -rf data/e2e && npx tsx server/index.ts',
    url: 'http://localhost:5178/api/health',
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: '5178',
      DAP_DATA_DIR: 'data/e2e',
      // Screenshot tests intentionally reuse the same fixture questions.
      DAP_DISABLE_DEDUPE: '1',
      // The e2e suite hammers the API far faster than any real user; keep the
      // rate limiter from 429-ing the run. The production default is unchanged.
      DAP_RATE_LIMIT_MAX: '100000',
    },
  },
});