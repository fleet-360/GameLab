import type { PGlite } from '@electric-sql/pglite';
import type { ClosableDb } from '../../server/db/index.js';
import { createPglite, pgliteDb } from '../../server/db/pglite.js';
import { loadMigrations, migrate } from '../../server/migrate.js';

export interface TestDb {
  /** The raw PGlite instance, for checks that need driver details. */
  pg: PGlite;
  /** The Db interface over it, as handlers get it. */
  db: ClosableDb;
  close(): Promise<void>;
}

/** A fresh in-memory database; migrated unless { migrated: false }. */
export async function createTestDb(options: { migrated?: boolean } = {}): Promise<TestDb> {
  const pg = await createPglite();
  const db = pgliteDb(pg);
  if (options.migrated !== false) await migrate(db, await loadMigrations());
  return { pg, db, close: () => pg.close() };
}

/** The SQLSTATE of a database error, for expect(...).rejects checks. */
export function sqlState(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined;
  }
  return undefined;
}
