import { defineConfig } from 'vitest/config';

// pnpm test:postgres: the schema tests, and the engine's rows and events written through the schema,
// on the Postgres server at $TEST_POSTGRES_URL. PGlite is
// PostgreSQL 19 and Neon creates new projects on Postgres 18, so CI runs these on a
// postgres:18-alpine service container. Each test file creates its own databases there, applies
// db/migrations with the runner, and drops them when it ends (tests/helpers/db.ts).
export default defineConfig({
  test: {
    include: ['tests/schema.test.ts', 'tests/engine-schema.test.ts'],
    environment: 'node',
    globalSetup: ['tests/helpers/postgres-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
