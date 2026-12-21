import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

// End-to-end tests: the API on a fresh in-memory PGlite (port 3101) and Vite in front of it
// (3100), which proxies /api as Vercel's rewrites do in production. The admin password and the
// secrets are random for each run and live only in this process's environment: the workers
// inherit them, and the tests read ADMIN_PASSWORD from there. Nothing is written to disk.
// Browsers: pnpm exec playwright install chromium.
const apiPort = 3101;
const webPort = 3100;
process.env.ADMIN_PASSWORD ??= randomBytes(18).toString('base64url');
process.env.ADMIN_SESSION_SECRET ??= randomBytes(32).toString('base64url');
process.env.PARTICIPANT_TOKEN_SECRET ??= randomBytes(32).toString('base64url');
process.env.CRON_SECRET ??= randomBytes(32).toString('base64url');
/** The API server itself, for the test hook that is not proxied (scripts/dev-api.ts). */
process.env.E2E_API_URL = `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://127.0.0.1:${webPort}`,
    locale: 'he-IL',
    // Not Israel, so the tests show that window times are entered and shown in Israel time.
    timezoneId: 'America/New_York',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], locale: 'he-IL', timezoneId: 'America/New_York' } }],
  webServer: [
    {
      command: 'tsx scripts/dev-api.ts',
      url: `http://127.0.0.1:${apiPort}/api/health`,
      env: {
        PORT: String(apiPort),
        DATABASE_URL: '',
        PGLITE_DATA_DIR: 'memory://',
        E2E_TEST_HOOKS: '1',
        ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
        ADMIN_SESSION_SECRET: process.env.ADMIN_SESSION_SECRET,
        PARTICIPANT_TOKEN_SECRET: process.env.PARTICIPANT_TOKEN_SECRET,
        CRON_SECRET: process.env.CRON_SECRET,
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'vite',
      url: `http://127.0.0.1:${webPort}/`,
      env: { WEB_PORT: String(webPort), API_PORT: String(apiPort) },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
