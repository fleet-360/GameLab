// pnpm db:seed: adds the three example games (server/seed.ts) to $DATABASE_URL, or else to the
// local PGlite database of pnpm dev. Games that are already there are left alone. PGlite allows
// one process at a time, so on the local database stop pnpm dev first.
import { errorForLog } from '../server/errors.js';
import { seedExampleGames } from '../server/seed.js';
import { loadEnvFile } from './lib/env-file.js';
import { openLocalDb } from './lib/local-db.js';

loadEnvFile();

/** Whether something answers where pnpm dev serves the API. */
async function devServerAnswers(port: string): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const port = process.env.PORT ?? '3001';
  if (!process.env.DATABASE_URL?.trim() && (await devServerAnswers(port))) {
    console.error(
      `Something answers on 127.0.0.1:${port}, probably pnpm dev on the local PGlite database, which allows one process at a time. Stop it, run pnpm db:seed, then start it again.`,
    );
    process.exitCode = 1;
    return;
  }
  const local = await openLocalDb();
  const db = local.open(process.env);
  try {
    console.log(`Database: ${local.label}.`);
    const { added, skipped } = await seedExampleGames(db);
    console.log(added.length > 0 ? `Added: ${added.join(', ')}.` : 'Nothing to add.');
    if (skipped.length > 0) console.log(`Already there, left alone: ${skipped.join(', ')}.`);
  } finally {
    await db.end();
    await local.close();
  }
}

main().catch((error: unknown) => {
  console.error(errorForLog(error));
  process.exitCode = 1;
});
