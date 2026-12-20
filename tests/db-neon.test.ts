// The Neon Db's transaction handling, against a stand-in pool: tests never reach a hosted database.
import { EventEmitter } from 'node:events';
import type { Pool } from '@neondatabase/serverless';
import { describe, expect, it, vi } from 'vitest';
import { TransactionMisuseError, TransactionRolledBackError } from '../server/db/index.js';
import { databaseHost, neonDb, openNeonDb } from '../server/db/neon.js';
import { MisconfiguredError } from '../server/env.js';

interface FakeResult {
  rows: unknown[];
  rowCount: number;
  command: string;
}

function fakePool(
  options: { failOn?: (sql: string) => Error | undefined; command?: (sql: string) => string | undefined } = {},
) {
  const calls: string[] = [];
  // pg's client is an EventEmitter: a connection that fails emits 'error' on it.
  const client = Object.assign(new EventEmitter(), {
    query: vi.fn<(sql: string, params?: readonly unknown[]) => Promise<FakeResult>>(async (sql) => {
      calls.push(sql);
      const error = options.failOn?.(sql);
      if (error) throw error;
      return { rows: [{ one: 1 }], rowCount: 1, command: options.command?.(sql) ?? sql.split(' ')[0] ?? '' };
    }),
    release: vi.fn(),
  });
  const pool = {
    connect: vi.fn(async () => client),
    end: vi.fn(async () => undefined),
  };
  return { pool, client, calls, db: neonDb(pool as unknown as Pool) };
}

describe('neonDb', () => {
  it('opens with BEGIN and the settings in one round trip, then commits', async () => {
    const { db, calls, client } = fakePool();
    const result = await db.transaction(async (tx) => (await tx.query('SELECT 1 AS one')).rows);
    expect(result).toEqual([{ one: 1 }]);
    expect(calls[0]).toMatch(/^BEGIN; SET LOCAL TimeZone = 'UTC'; SET LOCAL statement_timeout = 10000;/);
    expect(calls.slice(1)).toEqual(['SELECT 1 AS one', 'COMMIT']);
    expect(client.release).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('rolls back and rethrows when the callback throws', async () => {
    const { db, calls, client } = fakePool();
    const boom = new Error('boom');
    await expect(
      db.transaction(async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(calls.at(-1)).toBe('ROLLBACK');
    expect(client.release).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('rejects with 25P02 when Postgres answers COMMIT with ROLLBACK', async () => {
    const { db, client } = fakePool({ command: (sql) => (sql === 'COMMIT' ? 'ROLLBACK' : undefined) });
    const error = await db.transaction(async () => 'resolved').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TransactionRolledBackError);
    expect(error).toMatchObject({ code: '25P02' });
    expect(client.release).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('sends parameters as text: numbers and booleans as strings, Dates in UTC', async () => {
    const { db, client } = fakePool();
    const when = new Date('2026-12-20T10:00:00.123Z');
    await db.transaction((tx) => tx.query('SELECT $1, $2, $3, $4', [when, 5, true, null]));
    expect(client.query).toHaveBeenCalledWith('SELECT $1, $2, $3, $4', ['2026-12-20T10:00:00.123Z', '5', 'true', null]);
  });

  it('rolls back when COMMIT fails', async () => {
    const commitError = new Error('deferred constraint');
    const { db, calls } = fakePool({ failOn: (sql) => (sql === 'COMMIT' ? commitError : undefined) });
    await expect(db.transaction(async () => 'ok')).rejects.toBe(commitError);
    expect(calls.slice(-2)).toEqual(['COMMIT', 'ROLLBACK']);
  });

  it('discards a connection whose ROLLBACK fails, and rethrows the first error', async () => {
    const queryError = new Error('connection lost');
    const rollbackError = new Error('still lost');
    const { db, client } = fakePool({
      failOn: (sql) => (sql === 'SELECT 1' ? queryError : sql === 'ROLLBACK' ? rollbackError : undefined),
    });
    await expect(db.transaction((tx) => tx.query('SELECT 1'))).rejects.toBe(queryError);
    expect(client.release).toHaveBeenCalledExactlyOnceWith(rollbackError);
  });

  it('rejects, instead of ending the process, when the connection fails in a transaction', async () => {
    const lost = new Error('Connection terminated unexpectedly');
    const { db, client } = fakePool({
      failOn: (sql) => {
        if (sql === 'SELECT 2') {
          // pg emits the error on the client and rejects the query in flight with it. With no
          // listener, emit would throw here instead.
          client.emit('error', lost);
          return lost;
        }
        return sql === 'ROLLBACK' ? new Error('Client was closed and is not queryable') : undefined;
      },
    });
    const run = db.transaction(async (tx) => {
      await tx.query('SELECT 1');
      await tx.query('SELECT 2');
    });
    await expect(run).rejects.toBe(lost);
    // Discarded by the pool, and still listening in case it emits again.
    expect(client.release).toHaveBeenCalledExactlyOnceWith(lost);
    expect(client.listenerCount('error')).toBe(1);
  });

  it('runs a plain query as a transaction of its own, with the same settings', async () => {
    const { db, calls } = fakePool();
    expect(await db.query('SELECT $1 AS one', [1])).toEqual({ rows: [{ one: 1 }], rowCount: 1 });
    expect(calls[0]).toMatch(/^BEGIN; SET LOCAL TimeZone = 'UTC'; SET LOCAL statement_timeout = 10000;/);
    expect(calls.slice(1)).toEqual(['SELECT $1 AS one', 'COMMIT']);
  });

  it('refuses the Db while its transaction is open, then serves it again', async () => {
    const { db, pool } = fakePool();
    await db.transaction(async () => {
      await expect(db.query('SELECT 1')).rejects.toThrow(TransactionMisuseError);
    });
    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(await db.query('SELECT 1')).toEqual({ rows: [{ one: 1 }], rowCount: 1 });
  });

  it('ends the pool once', async () => {
    const { db, pool } = fakePool();
    await db.end();
    await db.end();
    expect(pool.end).toHaveBeenCalledTimes(1);
  });
});

describe('openNeonDb', () => {
  it('fails closed without a valid DATABASE_URL', () => {
    expect(() => openNeonDb({})).toThrow(MisconfiguredError);
    expect(() => openNeonDb({ DATABASE_URL: 'mysql://x' })).toThrow(MisconfiguredError);
  });

  it('creates a pool without connecting', async () => {
    const db = openNeonDb({ DATABASE_URL: 'postgresql://user:pass@example.invalid/db?sslmode=require' });
    await db.end();
  });
});

describe('databaseHost', () => {
  it('names the host the driver connects to, and nothing else from the URL', () => {
    expect(
      databaseHost({ DATABASE_URL: 'postgresql://owner:npg_secret@ep-x-pooler.example.invalid/neondb?sslmode=require' }),
    ).toBe('ep-x-pooler.example.invalid');
    expect(() => databaseHost({})).toThrow(MisconfiguredError);
  });
});
