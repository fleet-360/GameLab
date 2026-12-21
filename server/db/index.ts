/**
 * The database interface every handler takes. Production uses Neon (./neon.ts); tests and the
 * local dev server use PGlite (./pglite.ts). Both behave the same way, so a handler that passes
 * on PGlite behaves the same on Neon.
 *
 * Parameters are plain scalars, sent to both drivers as the same text (toWireParams): numbers and
 * booleans as String(value), Dates as ISO 8601 in UTC. A number is never read as a time, so pass
 * a Date for a timestamptz. Send jsonb as JSON.stringify(value) with a ::jsonb cast, and a list as
 * a JSON string unpacked in SQL.
 *
 * Results: int2, int4 and int8 become numbers (int8 throws beyond Number.MAX_SAFE_INTEGER, so
 * count(*) is a number); numeric stays a string (exact); timestamptz becomes a Date; json and
 * jsonb are parsed; date, timestamp and interval stay strings. See ./types.ts.
 */

export type SqlParam = string | number | boolean | Date | null;

export type Row = Record<string, unknown>;

export interface QueryResult<R = Row> {
  rows: R[];
  /** Rows returned by a SELECT, or rows changed by INSERT, UPDATE or DELETE. */
  rowCount: number;
}

export interface Queryable {
  query<R = Row>(sql: string, params?: readonly SqlParam[]): Promise<QueryResult<R>>;
}

/** The handle a transaction callback gets. Use it, not the Db, for every query in the callback. */
export interface Tx extends Queryable {
  /** Runs several statements with no parameters, such as a migration file. */
  exec(sql: string): Promise<void>;
}

export interface TransactionOptions {
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
  idleTimeoutMs?: number;
}

export interface Db extends Queryable {
  /**
   * Runs fn in one transaction (READ COMMITTED): commits when fn resolves and rolls back when it
   * throws. If a statement failed and fn caught the error, Postgres can only roll back, so the call
   * rejects with SQLSTATE 25P02 even though fn resolved. While the transaction is open, this Db
   * refuses other calls, so a stray query cannot escape it.
   */
  transaction<T>(fn: (tx: Tx) => Promise<T>, options?: TransactionOptions): Promise<T>;
}

export interface ClosableDb extends Db {
  /** Releases the connection. The api/ files call it before returning their response. */
  end(): Promise<void>;
}

export const DEFAULT_TRANSACTION_OPTIONS: Readonly<Required<TransactionOptions>> = {
  // A request that waits this long is stuck: fail it, and the client retries on its next poll.
  statementTimeoutMs: 10_000,
  lockTimeoutMs: 5_000,
  // Ends the session of a function that died inside a transaction, so its locks go away.
  idleTimeoutMs: 15_000,
};

/**
 * The text each parameter is sent as, the same for both drivers (pglite.ts also turns off PGlite's
 * own rewriting of boolean and bytea text). Without it, PGlite would turn a number bound to a
 * timestamp parameter into a time while Neon sends the digits, which fail. A Date must fall in
 * the years 1 to 9999, which ISO 8601 text writes as four digits; server times always do.
 */
export function toWireParams(params: readonly SqlParam[]): (string | null)[] {
  return params.map((value) => {
    if (value == null) return null;
    if (value instanceof Date) {
      const year = value.getUTCFullYear(); // NaN for an invalid Date
      if (!(year >= 1 && year <= 9999)) {
        throw new RangeError('A Date parameter must be a valid date in the years 1 to 9999');
      }
      return value.toISOString();
    }
    return typeof value === 'string' ? value : String(value);
  });
}

/**
 * The rejection of a transaction whose COMMIT Postgres answered with ROLLBACK, because a statement
 * failed and the callback caught its error. Both drivers throw this class.
 */
export class TransactionRolledBackError extends Error {
  override name = 'TransactionRolledBackError';
  readonly code = '25P02';

  constructor() {
    super('Transaction was rolled back instead of committed');
  }
}

/** The SET LOCAL statements every transaction starts with: UTC and timeouts. */
export function transactionSettings(options: TransactionOptions = {}): string {
  const { statementTimeoutMs, lockTimeoutMs, idleTimeoutMs } = { ...DEFAULT_TRANSACTION_OPTIONS, ...options };
  for (const [name, value] of Object.entries({ statementTimeoutMs, lockTimeoutMs, idleTimeoutMs })) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${name} must be a whole number of milliseconds, got ${value}`);
    }
  }
  return [
    `SET LOCAL TimeZone = 'UTC'`,
    `SET LOCAL statement_timeout = ${statementTimeoutMs}`,
    `SET LOCAL lock_timeout = ${lockTimeoutMs}`,
    `SET LOCAL idle_in_transaction_session_timeout = ${idleTimeoutMs}`,
  ].join('; ');
}

/**
 * Server time for a transaction. Read it once, after the transaction has taken its locks, and
 * pass it to the engine (CLAUDE.md): never use the function's clock for a game decision.
 */
export async function readNow(tx: Queryable): Promise<Date> {
  const { rows } = await tx.query<{ now: unknown }>(
    `SELECT date_trunc('milliseconds', clock_timestamp()) AS now`,
  );
  const now = rows[0]?.now;
  if (!(now instanceof Date)) throw new Error('readNow: the database returned no timestamp');
  return now;
}

/**
 * The SQLSTATE and constraint name of a database error, the same on Neon and PGlite; undefined
 * for anything else.
 */
export function databaseError(error: unknown): { code: string | undefined; constraint: string | undefined } {
  const fields = typeof error === 'object' && error !== null ? (error as { code?: unknown; constraint?: unknown }) : {};
  return {
    code: typeof fields.code === 'string' ? fields.code : undefined,
    constraint: typeof fields.constraint === 'string' ? fields.constraint : undefined,
  };
}

/** Thrown when a Db or a transaction handle is used in a way that would escape the transaction. */
export class TransactionMisuseError extends Error {
  override name = 'TransactionMisuseError';
}

/**
 * Wraps a driver's transaction handle so that a query started after the transaction has finished
 * (usually a missing await) fails loudly instead of running outside it.
 */
export function guardTx(inner: Tx): { tx: Tx; close: () => void } {
  let open = true;
  const check = (): void => {
    if (!open) {
      throw new TransactionMisuseError(
        'This transaction has already finished: a query in its callback was not awaited.',
      );
    }
  };
  return {
    tx: {
      async query<R = Row>(sql: string, params?: readonly SqlParam[]): Promise<QueryResult<R>> {
        check();
        return inner.query<R>(sql, params);
      },
      async exec(sql: string): Promise<void> {
        check();
        await inner.exec(sql);
      },
    },
    close: () => {
      open = false;
    },
  };
}

/** Refuses calls on a Db while its transaction is open. */
export function busyError(call: string): TransactionMisuseError {
  return new TransactionMisuseError(
    `${call} was called while this Db has an open transaction: use the transaction's tx instead.`,
  );
}
