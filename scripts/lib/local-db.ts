import type { ClosableDb } from '../../server/db/index.js';
import { databaseHost, openNeonDb } from '../../server/db/neon.js';
import { createPglite, pgliteDb } from '../../server/db/pglite.js';
import type { EnvSource } from '../../server/env.js';
import { loadMigrations, migrate } from '../../server/migrate.js';

export interface LocalDb {
  /** Opens a Db per request, as the api/ files do. */
  readonly open: (env: EnvSource) => ClosableDb;
  /** Where the data lives, for the console. */
  readonly label: string;
  /** Whether it is the local PGlite folder, which only one process may open at a time. */
  readonly local: boolean;
  close(): Promise<void>;
}

/**
 * The database of pnpm dev and pnpm db:seed. With DATABASE_URL (in the environment or .env) it is
 * that Neon branch, migrated with pnpm db:migrate. Without it, a PGlite database in .pglite/
 * (PGLITE_DATA_DIR overrides it, and memory:// keeps it in memory), migrated here.
 */
export async function openLocalDb(): Promise<LocalDb> {
  if (process.env.DATABASE_URL?.trim()) {
    return {
      open: openNeonDb,
      label: `DATABASE_URL at ${databaseHost(process.env)} (run pnpm db:migrate to update its schema)`,
      local: false,
      close: () => Promise.resolve(),
    };
  }
  const dataDir = process.env.PGLITE_DATA_DIR?.trim() || '.pglite';
  const pg = await createPglite(dataDir);
  const { applied } = await migrate(pgliteDb(pg), await loadMigrations());
  return {
    open: () => pgliteDb(pg),
    label: `PGlite in ${dataDir}${applied.length > 0 ? `, applied ${applied.join(', ')}` : ''}`,
    local: !dataDir.startsWith('memory://'),
    close: () => pg.close(),
  };
}
