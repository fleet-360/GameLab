/**
 * Neon implementation of the Db interface: the @neondatabase/serverless Pool over WebSocket.
 * Node 24 has a global WebSocket, so no `ws` package is needed. The api/ files open one pool per
 * request and end it before returning (CLAUDE.md).
 */
import { Client, Pool, types } from '@neondatabase/serverless';
import { readEnv, type EnvSource } from '../env.js';
import { errorForLog } from '../errors.js';
import {
  busyError,
  guardTx,
  toWireParams,
  transactionSettings,
  TransactionRolledBackError,
  type ClosableDb,
  type QueryResult,
  type Row,
  type SqlParam,
  type TransactionOptions,
  type Tx,
} from './index.js';
import { ARRAY_ELEMENT, PARSER_OVERRIDES } from './types.js';

const parseTextArray = types.getTypeParser(1009, 'text') as (text: string) => unknown;

/** Applies an element parser to every non-null item of a parsed array, at any depth. */
function mapArray(value: unknown, parse: (text: string) => unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => mapArray(item, parse));
  return typeof value === 'string' ? parse(value) : value;
}

/** pg-style type parsing with the overrides both drivers share (./types.ts), arrays included. */
export function getTypeParser(oid: number, format?: 'text' | 'binary'): unknown {
  if (format !== 'binary') {
    const override = PARSER_OVERRIDES[oid];
    if (override) return override;
    const element = ARRAY_ELEMENT[oid];
    const parseElement = element === undefined ? undefined : PARSER_OVERRIDES[element];
    if (parseElement) return (text: string) => mapArray(parseTextArray(text), parseElement);
  }
  return types.getTypeParser(oid, format);
}

function toResult<R>(result: { rows: unknown[]; rowCount: number | null }): QueryResult<R> {
  return { rows: result.rows as R[], rowCount: result.rowCount ?? 0 };
}

/** Opens a Db on $DATABASE_URL. Throws MisconfiguredError if the variable is missing or invalid. */
export function openNeonDb(env: EnvSource): ClosableDb {
  const { DATABASE_URL } = readEnv(env, ['DATABASE_URL']);
  const pool = new Pool({
    connectionString: DATABASE_URL,
    // One request uses one connection at a time: a Db refuses queries while its transaction is open.
    max: 1,
    connectionTimeoutMillis: 5_000,
    types: { getTypeParser },
  });
  // A connection that fails while idle in the pool is reported here: an 'error' event with no
  // listener would end the process.
  pool.on('error', (error: Error) => {
    console.error('database: an idle connection failed:', errorForLog(error));
  });
  return neonDb(pool);
}

/** The host the driver connects to for $DATABASE_URL, for messages: the rest holds the password. */
export function databaseHost(env: EnvSource): string {
  const { DATABASE_URL } = readEnv(env, ['DATABASE_URL']);
  // Reads the URL the way the driver does, without connecting.
  return new Client({ connectionString: DATABASE_URL }).host;
}

export function neonDb(pool: Pool): ClosableDb {
  let inTransaction = false;
  let ended = false;

  async function transaction<T>(fn: (tx: Tx) => Promise<T>, options?: TransactionOptions): Promise<T> {
    if (inTransaction) throw busyError('db.transaction');
    const settings = transactionSettings(options);
    inTransaction = true;
    try {
      const client = await pool.connect();
      let broken: Error | undefined;
      // A connection that fails while checked out emits 'error' on its client, which would end the
      // process with no listener. The query in flight rejects with the same error.
      const onError = (error: Error): void => {
        broken ??= error;
      };
      client.on('error', onError);
      try {
        // One round trip: BEGIN and the SET LOCAL statements.
        await client.query(`BEGIN; ${settings}`);
        const { tx, close } = guardTx({
          query: async <R>(sql: string, params: readonly SqlParam[] = []) =>
            toResult<R>(await client.query(sql, toWireParams(params))),
          exec: async (sql: string) => {
            await client.query(sql);
          },
        });
        let result: T;
        try {
          result = await fn(tx);
        } finally {
          close();
        }
        // After a failed statement Postgres answers COMMIT with ROLLBACK and no error.
        const committed = await client.query('COMMIT');
        if (committed.command === 'ROLLBACK') throw new TransactionRolledBackError();
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          // The connection is unusable: release it with the error so the pool discards it.
          broken ??= rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
        }
        throw error;
      } finally {
        // A broken client keeps the listener for any later error, and the pool discards it.
        if (broken === undefined) client.removeListener('error', onError);
        client.release(broken);
      }
    } finally {
      inTransaction = false;
    }
  }

  return {
    // One statement as a transaction of its own, so that it runs with the same settings.
    async query<R = Row>(sql: string, params: readonly SqlParam[] = []): Promise<QueryResult<R>> {
      if (inTransaction) throw busyError('db.query');
      return transaction((tx) => tx.query<R>(sql, params));
    },

    transaction,

    async end(): Promise<void> {
      if (ended) return;
      ended = true;
      await pool.end();
    },
  };
}
