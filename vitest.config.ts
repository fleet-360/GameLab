import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Each test file starts its own PGlite (Postgres in WebAssembly), which takes a moment.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
