import { randomBytes } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import type { Pool as NeonPool } from '@neondatabase/serverless';
import pg from 'pg';
import type { ClosableDb } from '../../server/db/index.js';
import { getTypeParser, neonDb } from '../../server/db/neon.js';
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

/** Rows and column names of a query run outside the Db interface. */
export interface RawResult<R> {
  rows: R[];
  fields: Array<{ name: string }>;
}

export interface SchemaTestDb {
  /** Where it runs: PGlite, or the Postgres server at $TEST_POSTGRES_URL. */
  server: 'pglite' | 'postgres';
  /** The Db interface, as handlers get it. */
  db: ClosableDb;
  /** Runs one statement outside the Db interface, for checks that need the column names. */
  raw<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<RawResult<R>>;
  /**
   * Another Db on the same database, as one request opens it: on Postgres a connection of its
   * own, so simultaneous requests really run at once; on PGlite, which has one connection, they
   * take turns. Its end() leaves the database open.
   */
  open(): ClosableDb;
  close(): Promise<void>;
}

/**
 * A fresh database with every migration applied by the runner, for the tests of the schema.
 * PGlite by default. When $TEST_POSTGRES_URL names a Postgres server (pnpm test:postgres; CI runs
 * postgres:18-alpine), each call creates its own database there and close() drops it, so every
 * test file runs on clean databases.
 */
export async function createSchemaTestDb(): Promise<SchemaTestDb> {
  const url = process.env.TEST_POSTGRES_URL;
  if (url) return createPostgresTestDb(url);
  const t = await createTestDb();
  return {
    server: 'pglite',
    db: t.db,
    async raw<R>(sql: string, params: unknown[] = []): Promise<RawResult<R>> {
      const { rows, fields } = await t.pg.query<R>(sql, params);
      return { rows, fields };
    },
    open: () => pgliteDb(t.pg),
    close: () => t.close(),
  };
}

/** A pool of one connection to the database at url, with the Db's type parsers. */
function testPool(url: string): pg.Pool {
  // pg's Pool has the API the Neon driver copies, so the Neon Db runs over it unchanged, with the
  // same type parsers, over plain TCP instead of a WebSocket.
  const pool = new pg.Pool({ connectionString: url, max: 1, types: { getTypeParser } });
  pool.on('error', (error) => {
    console.error('test database: an idle connection failed:', error.message);
  });
  return pool;
}

async function createPostgresTestDb(url: string): Promise<SchemaTestDb> {
  const name = `gamelab_test_${randomBytes(8).toString('hex')}`;
  await withServer(url, (client) => client.query(`CREATE DATABASE ${name}`));
  const drop = (): Promise<unknown> =>
    withServer(url, (client) => client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
  const target = new URL(url);
  target.pathname = `/${name}`;
  const pool = testPool(target.href);
  const db = neonDb(pool as unknown as NeonPool);
  try {
    await migrate(db, await loadMigrations());
  } catch (error) {
    await db.end();
    await drop();
    throw error;
  }
  return {
    server: 'postgres',
    db,
    async raw<R>(sql: string, params: unknown[] = []): Promise<RawResult<R>> {
      const { rows, fields } = await pool.query(sql, params);
      return { rows: rows as R[], fields };
    },
    open: () => neonDb(testPool(target.href) as unknown as NeonPool),
    async close(): Promise<void> {
      await db.end();
      await drop();
    },
  };
}

/** Runs fn on a connection to the database named in url (the server's maintenance database). */
export async function withServer<T>(url: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** The SQLSTATE of a database error, for expect(...).rejects checks. */
export function sqlState(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined;
  }
  return undefined;
}
