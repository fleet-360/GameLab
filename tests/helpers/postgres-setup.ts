// Global setup of pnpm test:postgres: fails at once without a server, and names its version in the log.
import { withServer } from './db.js';

export async function setup(): Promise<void> {
  const url = process.env.TEST_POSTGRES_URL;
  if (!url) {
    throw new Error(
      'TEST_POSTGRES_URL is not set. pnpm test:postgres runs the schema tests on a Postgres server, ' +
        'for example: docker run --rm -e POSTGRES_HOST_AUTH_METHOD=trust -p 5432:5432 postgres:18-alpine, ' +
        'then TEST_POSTGRES_URL=postgres://postgres@localhost:5432/postgres',
    );
  }
  const version = await withServer(url, async (client) => {
    const { rows } = await client.query<{ server_version: string }>('SHOW server_version');
    return rows[0]?.server_version ?? 'unknown';
  });
  console.log(`Schema tests on PostgreSQL ${version}`);
}
