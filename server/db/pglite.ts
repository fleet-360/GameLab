/**
 * PGlite implementation of the Db interface: Postgres compiled to WebAssembly, in process.
 * Used by the tests and by the local dev server, never by a deployment.
 */
import { PGlite, types } from '@electric-sql/pglite';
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
import { PARSER_OVERRIDES } from './types.js';

/**
 * toWireParams sends every parameter as text, which PGlite passes on unchanged except for boolean
 * and bytea parameters: it rewrites or refuses that text before Postgres sees it (and refusing it
 * leaves the transaction open where Neon's would abort). Pass text on, so Postgres decides on
 * both. Other values, which only direct callers of the PGlite instance send, keep PGlite's own
 * serializer: a value it cannot write would break the connection for every later query.
 */
function keepText(oid: 16 | 17): (value: unknown) => string {
  const serialize = types.serializers[oid];
  if (!serialize) throw new Error(`PGlite has no serializer for type ${oid}`);
  return (value) => (typeof value === 'string' ? value : serialize(value));
}
const SERIALIZER_OVERRIDES = { 16: keepText(16), 17: keepText(17) };

/**
 * Starts a PGlite database. Without dataDir it lives in memory; with a folder it persists there.
 */
export async function createPglite(dataDir?: string): Promise<PGlite> {
  // One options object: PGlite ignores a second argument when the first is not a string.
  const pg = new PGlite({
    ...(dataDir === undefined ? {} : { dataDir }),
    parsers: PARSER_OVERRIDES,
    serializers: SERIALIZER_OVERRIDES,
  });
  await pg.waitReady;
  return pg;
}

/**
 * PGlite has a single connection. Every Db made from one instance takes its turn through this
 * queue, so a plain query never runs inside another caller's open transaction.
 */
class Queue {
  #tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(fn);
    this.#tail = result.catch(() => undefined);
    return result;
  }
}

const queues = new WeakMap<PGlite, Queue>();

function queueFor(pg: PGlite): Queue {
  let queue = queues.get(pg);
  if (!queue) {
    queue = new Queue();
    queues.set(pg, queue);
  }
  return queue;
}

function toResult<R>(result: { rows: unknown[]; affectedRows?: number }): QueryResult<R> {
  return { rows: result.rows as R[], rowCount: result.affectedRows || result.rows.length };
}

/**
 * A Db over a PGlite instance, one per request or test, like one Neon pool per request.
 * end() does not close the shared instance: close it with pg.close().
 */
export function pgliteDb(pg: PGlite): ClosableDb {
  const queue = queueFor(pg);
  let inTransaction = false;

  async function transaction<T>(fn: (tx: Tx) => Promise<T>, options?: TransactionOptions): Promise<T> {
    if (inTransaction) throw busyError('db.transaction');
    const settings = transactionSettings(options);
    inTransaction = true;
    let resolved = false;
    try {
      return await queue.run(() =>
        pg.transaction(async (raw) => {
          await raw.exec(settings);
          const { tx, close } = guardTx({
            query: async <R>(sql: string, params: readonly SqlParam[] = []) =>
              toResult<R>(await raw.query(sql, toWireParams(params))),
            exec: async (sql: string) => {
              await raw.exec(sql);
            },
          });
          try {
            const result = await fn(tx);
            resolved = true;
            return result;
          } finally {
            close();
          }
        }),
      );
    } catch (error) {
      // fn resolved, so this came from COMMIT: PGlite throws its own 25P02 when Postgres rolled
      // back instead. Throw the class neon.ts throws for the same case.
      if (resolved && typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '25P02') {
        throw new TransactionRolledBackError();
      }
      throw error;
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

    async end(): Promise<void> {},
  };
}
