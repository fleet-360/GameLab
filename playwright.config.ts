import { defineConfig } from '@playwright/test';

// End-to-end tests run against the local dev server on a fresh in-memory PGlite. Stage 0 has an
// API smoke test only; the browser tests arrive with the participant screens (stage 3), together
// with the browsers they need (pnpm exec playwright install).
const port = 3101;

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    locale: 'he-IL',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'tsx scripts/dev-api.ts',
    url: `http://127.0.0.1:${port}/api/health`,
    env: { PORT: String(port), DATABASE_URL: '', PGLITE_DATA_DIR: 'memory://' },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
