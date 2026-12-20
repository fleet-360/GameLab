// pnpm db:migrate: applies db/migrations to $DATABASE_URL (a Neon branch), from the environment
// or from .env. Production is migrated only by hand, from main (CLAUDE.md, "Deployment notes").
import { databaseHost, openNeonDb } from '../server/db/neon.js';
import { MisconfiguredError } from '../server/env.js';
import { errorForLog } from '../server/errors.js';
import { loadMigrations, migrate } from '../server/migrate.js';
import { loadEnvFile } from './lib/env-file.js';

loadEnvFile();

async function main(): Promise<void> {
  const migrations = await loadMigrations();
  const db = openNeonDb(process.env);
  try {
    console.log(`Migrating the database at ${databaseHost(process.env)} (${migrations.length} migration files)`);
    const { applied, alreadyApplied } = await migrate(db, migrations);
    console.log(`Already applied: ${alreadyApplied}.`);
    console.log(applied.length > 0 ? `Applied now: ${applied.join(', ')}.` : 'Nothing to apply.');
  } finally {
    await db.end();
  }
}

main().catch((error: unknown) => {
  if (error instanceof MisconfiguredError) {
    console.error(`${error.message}: set DATABASE_URL in the environment or in .env.`);
  } else {
    console.error(errorForLog(error));
  }
  process.exitCode = 1;
});
