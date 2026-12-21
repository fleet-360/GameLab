import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // A whole simulated class over HTTP: pnpm test:postgres runs it (vitest.postgres.config.ts).
    exclude: [...configDefaults.exclude, 'tests/export-simulation.test.ts'],
    environment: 'node',
    // Each test file starts its own PGlite (Postgres in WebAssembly), which takes a moment.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // pnpm test:coverage (CI): the game engine must stay above 95% line coverage. Vitest fails
    // the run when the coverage is below the threshold, so 95.01 means "above 95%".
    coverage: {
      provider: 'v8',
      include: ['src/engine/**/*.ts'],
      reporter: ['text', 'text-summary'],
      thresholds: { lines: 95.01 },
    },
  },
});
