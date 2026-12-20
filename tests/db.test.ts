import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  readNow,
  toWireParams,
  transactionSettings,
  TransactionMisuseError,
  TransactionRolledBackError,
  type ClosableDb,
  type Tx,
} from '../server/db/index.js';
import { getTypeParser } from '../server/db/neon.js';
import { pgliteDb } from '../server/db/pglite.js';
import { createTestDb, sqlState, type TestDb } from './helpers/db.js';

let t: TestDb;
let db: ClosableDb;

beforeAll(async () => {
  t = await createTestDb({ migrated: false });
  db = t.db;
});

afterAll(async () => {
  await t.close();
});

describe('query', () => {
  it('returns rows, and rowCount for SELECT and for changed rows', async () => {
    await db.query('CREATE TEMP TABLE q_rows (n int)');
    const inserted = await db.query('INSERT INTO q_rows VALUES (1), (2), (3)');
    expect(inserted.rowCount).toBe(3);
    const selected = await db.query<{ n: number }>('SELECT n FROM q_rows WHERE n > $1 ORDER BY n', [1]);
    expect(selected.rows).toEqual([{ n: 2 }, { n: 3 }]);
    expect(selected.rowCount).toBe(2);
    expect((await db.query('UPDATE q_rows SET n = 0 WHERE n > 10')).rowCount).toBe(0);
    const deleted = await db.query<{ n: number }>('DELETE FROM q_rows WHERE n = 1 RETURNING n');
    expect(deleted.rowCount).toBe(1);
    expect(deleted.rows).toEqual([{ n: 1 }]);
  });

  it('passes scalar parameters, including Dates and null', async () => {
    const when = new Date('2026-12-20T10:00:00.123Z');
    const { rows } = await db.query<{ a: string; b: number; c: boolean; d: Date; e: null }>(
      'SELECT $1::text AS a, $2::int AS b, $3::boolean AS c, $4::timestamptz AS d, $5::text AS e',
      ['שלום', 7, false, when, null],
    );
    expect(rows[0]).toEqual({ a: 'שלום', b: 7, c: false, d: when, e: null });
  });

  it('sends every parameter as the same text on both drivers', () => {
    const when = new Date('2026-12-20T10:00:00.123Z');
    expect(toWireParams(['א', 7, -0.5, true, false, when, null])).toEqual([
      'א',
      '7',
      '-0.5',
      'true',
      'false',
      '2026-12-20T10:00:00.123Z',
      null,
    ]);
  });

  it('refuses a Date that ISO 8601 cannot write with a four-digit year, or an invalid one', () => {
    expect(toWireParams([new Date('0001-01-01T00:00:00Z')])).toEqual(['0001-01-01T00:00:00.000Z']);
    expect(toWireParams([new Date('9999-12-31T23:59:59.999Z')])).toEqual(['9999-12-31T23:59:59.999Z']);
    for (const bad of [new Date(Date.UTC(10000, 0, 1)), new Date('0000-06-01T00:00:00Z'), new Date(Number.NaN)]) {
      expect(() => toWireParams([bad])).toThrow(RangeError);
    }
  });

  it('lets Postgres read the text bound to a boolean parameter, as Neon does', async () => {
    const { rows } = await db.query<{ a: boolean; b: boolean }>('SELECT $1::boolean AS a, $2::boolean AS b', ['tru', 'off']);
    expect(rows[0]).toEqual({ a: true, b: false });
    // Postgres itself refuses 2, with its own SQLSTATE, instead of a driver-side error.
    expect(sqlState(await db.query('SELECT $1::boolean', [2]).catch((e: unknown) => e))).toBe('22P02');
  });

  it('leaves values other than text to PGlite on the raw instance, so its connection stays usable', async () => {
    const { rows } = await t.pg.query<{ a: boolean; b: boolean }>('SELECT $1::boolean AS a, $2::boolean AS b', [true, 'off']);
    expect(rows[0]).toEqual({ a: true, b: false });
    const bytes = await t.pg.query<{ n: number }>('SELECT length($1::bytea) AS n', [new Uint8Array([1, 2, 3])]);
    expect(bytes.rows[0]).toEqual({ n: 3 });
    expect((await db.query<{ n: number }>('SELECT $1::int AS n', [5])).rows).toEqual([{ n: 5 }]);
  });

  it('refuses a number for a timestamptz, as Neon does, and sends a Date as UTC text', async () => {
    const error = await db.query('SELECT $1::timestamptz AS t', [1797760830000]).catch((e: unknown) => e);
    expect(sqlState(error)).toBe('22008');
    const when = new Date('2026-12-20T10:00:00.123Z');
    const { rows } = await db.query<{ t: string }>('SELECT $1::text AS t', [when]);
    expect(rows[0]?.t).toBe('2026-12-20T10:00:00.123Z');
  });

  it('sends jsonb as a JSON string', async () => {
    const value = { actions: ['א', 'ב'], payoff: [1, -2.5] };
    const { rows } = await db.query<{ v: unknown }>('SELECT $1::jsonb AS v', [JSON.stringify(value)]);
    expect(rows[0]?.v).toEqual(value);
  });
});

describe('result types, the same on Neon and PGlite', () => {
  // Each expression is parsed by PGlite, and its text form by the Neon parser for the same type.
  const cases: Array<[string, string, unknown]> = [
    ['int2', '7::int2', 7],
    ['int4', '(-42)::int4', -42],
    ['int8', '9007199254740991::int8', Number.MAX_SAFE_INTEGER],
    ['count(*)', '(SELECT count(*) FROM (VALUES (1), (2)) AS v (x))', 2],
    ['numeric', '12.50::numeric(10, 2)', '12.50'],
    ['boolean', 'true', true],
    ['text', `'דנה'::text`, 'דנה'],
    ['uuid', `'6f1c8f9e-1c2b-4b9a-9d2e-0a1b2c3d4e5f'::uuid`, '6f1c8f9e-1c2b-4b9a-9d2e-0a1b2c3d4e5f'],
    ['jsonb', `'{"a": [1, "x"], "b": null}'::jsonb`, { a: [1, 'x'], b: null }],
    ['timestamptz', `'2026-12-20 10:00:00.123+00'::timestamptz`, new Date('2026-12-20T10:00:00.123Z')],
    ['date', `'2026-12-20'::date`, '2026-12-20'],
    ['timestamp', `'2026-12-20 10:00:00'::timestamp`, '2026-12-20 10:00:00'],
    ['interval', `'90 seconds'::interval`, '00:01:30'],
    ['int4[]', 'ARRAY[1, 2]::int4[]', [1, 2]],
    ['text[]', `ARRAY['א', 'b']::text[]`, ['א', 'b']],
    ['int8[] with a null', 'ARRAY[1, NULL, 9007199254740991]::int8[]', [1, null, Number.MAX_SAFE_INTEGER]],
    ['int8[][]', 'ARRAY[[1, 2], [3, 4]]::int8[]', [[1, 2], [3, 4]]],
    ['array_agg(count(*))', '(SELECT array_agg(c) FROM (SELECT count(*) AS c FROM (VALUES (1), (2)) AS v (x)) AS s)', [2]],
    ['numeric[]', `ARRAY['12.50', '0.1']::numeric[]`, ['12.50', '0.1']],
    ['date[]', `ARRAY['2026-12-20']::date[]`, ['2026-12-20']],
    ['timestamp[]', `ARRAY['2026-12-20 10:00:00']::timestamp[]`, ['2026-12-20 10:00:00']],
    ['interval[]', `ARRAY['90 seconds']::interval[]`, ['00:01:30']],
    ['timestamptz[]', `ARRAY['2026-12-20 10:00:00.123+00']::timestamptz[]`, [new Date('2026-12-20T10:00:00.123Z')]],
    ['timestamptz before year 100', `'0050-06-01 12:00:00+00'::timestamptz`, new Date('0050-06-01T12:00:00.000Z')],
    ['timestamptz BC', `'0044-03-15 12:00:00+00 BC'::timestamptz`, new Date('-000043-03-15T12:00:00.000Z')],
    ['timestamptz[] BC', `ARRAY['0044-03-15 12:00:00+00 BC']::timestamptz[]`, [new Date('-000043-03-15T12:00:00.000Z')]],
  ];

  it.each(cases)('%s', async (_name, expression, expected) => {
    const { rows } = await db.query<{ value: unknown; text: string; oid: number }>(
      `SELECT ${expression} AS value, (${expression})::text AS text, pg_typeof(${expression})::oid::int AS oid`,
    );
    const row = rows[0];
    expect(row?.value).toEqual(expected);
    const parse = getTypeParser(row?.oid ?? 0, 'text') as (text: string) => unknown;
    expect(parse(row?.text ?? '')).toEqual(expected);
  });

  it('refuses an int8 that a number cannot hold, in both drivers', async () => {
    await expect(db.query('SELECT 9007199254740993::int8 AS v')).rejects.toThrow(RangeError);
    const parse = getTypeParser(20, 'text') as (text: string) => unknown;
    expect(() => parse('9007199254740993')).toThrow(RangeError);
  });
});

describe('transaction', () => {
  it('commits when the callback resolves', async () => {
    await db.query('CREATE TEMP TABLE t_commit (n int)');
    const result = await db.transaction(async (tx) => {
      await tx.query('INSERT INTO t_commit VALUES (1)');
      return 'done';
    });
    expect(result).toBe('done');
    expect((await db.query('SELECT n FROM t_commit')).rows).toEqual([{ n: 1 }]);
  });

  it('rejects with 25P02 when the callback swallows a failed statement, and keeps nothing', async () => {
    await db.query('CREATE TEMP TABLE t_swallow (n int PRIMARY KEY)');
    const error = await db
      .transaction(async (tx) => {
        await tx.query('INSERT INTO t_swallow VALUES (1)');
        await tx.query('INSERT INTO t_swallow VALUES (1)').catch(() => undefined);
        return 'resolved';
      })
      .catch((e: unknown) => e);
    expect(sqlState(error)).toBe('25P02');
    expect(error).toBeInstanceOf(TransactionRolledBackError);
    expect((await db.query('SELECT n FROM t_swallow')).rows).toEqual([]);
  });

  it('aborts on a bad boolean parameter whose error the callback swallows, as Neon does', async () => {
    await db.query('CREATE TEMP TABLE t_flags (id int, done boolean)');
    const error = await db
      .transaction(async (tx) => {
        await tx.query('INSERT INTO t_flags VALUES (1, false)');
        await tx.query('UPDATE t_flags SET done = $1', [2]).catch(() => undefined);
        return 'resolved';
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TransactionRolledBackError);
    expect((await db.query('SELECT id FROM t_flags')).rows).toEqual([]);
  });

  it('rolls back and rethrows when the callback throws', async () => {
    await db.query('CREATE TEMP TABLE t_rollback (n int)');
    const boom = new Error('boom');
    await expect(
      db.transaction(async (tx) => {
        await tx.query('INSERT INTO t_rollback VALUES (1)');
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect((await db.query('SELECT n FROM t_rollback')).rows).toEqual([]);
  });

  it('rejects when COMMIT fails on a deferred constraint, and keeps nothing', async () => {
    await db.query('CREATE TEMP TABLE t_deferred (n int UNIQUE DEFERRABLE INITIALLY DEFERRED)');
    const error: unknown = await db
      .transaction(async (tx) => {
        await tx.query('INSERT INTO t_deferred VALUES (1)');
        await tx.query('INSERT INTO t_deferred VALUES (1)');
      })
      .catch((e: unknown) => e);
    expect(sqlState(error)).toBe('23505');
    expect((await db.query('SELECT n FROM t_deferred')).rows).toEqual([]);
  });

  it('starts every transaction, and every plain query, in UTC with its timeouts', async () => {
    const inside = await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `SELECT current_setting('TimeZone') AS tz, current_setting('statement_timeout') AS st,
                current_setting('lock_timeout') AS lt, current_setting('idle_in_transaction_session_timeout') AS it`,
      );
      return rows[0];
    });
    expect(inside).toEqual({ tz: 'UTC', st: '10s', lt: '5s', it: '15s' });
    const plain = await db.query(
      `SELECT current_setting('TimeZone') AS tz, current_setting('statement_timeout') AS st,
              current_setting('lock_timeout') AS lt, current_setting('idle_in_transaction_session_timeout') AS it`,
    );
    expect(plain.rows[0]).toEqual(inside);
    // Only for that statement: the session keeps its own settings.
    expect((await t.pg.query(`SELECT current_setting('statement_timeout') AS st`)).rows[0]).toEqual({ st: '0' });
  });

  it('takes other timeouts when asked', async () => {
    const st = await db.transaction(
      async (tx) => (await tx.query<{ st: string }>(`SELECT current_setting('statement_timeout') AS st`)).rows[0]?.st,
      { statementTimeoutMs: 60_000 },
    );
    expect(st).toBe('1min');
    expect(() => transactionSettings({ lockTimeoutMs: -1 })).toThrow(RangeError);
    expect(() => transactionSettings({ idleTimeoutMs: 1.5 })).toThrow(RangeError);
  });

  it('runs several statements with exec', async () => {
    const count = await db.transaction(async (tx) => {
      await tx.exec('CREATE TEMP TABLE t_exec (n int); INSERT INTO t_exec VALUES (1), (2);');
      return (await tx.query<{ n: number }>('SELECT count(*) AS n FROM t_exec')).rows[0]?.n;
    });
    expect(count).toBe(2);
  });

  it('refuses the Db while its transaction is open', async () => {
    await db.transaction(async () => {
      await expect(db.query('SELECT 1')).rejects.toThrow(TransactionMisuseError);
      await expect(db.transaction(async () => undefined)).rejects.toThrow(TransactionMisuseError);
    });
    expect((await db.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
  });

  it('refuses a transaction handle after the transaction has finished', async () => {
    let leaked: Tx | undefined;
    await db.transaction(async (tx) => {
      leaked = tx;
    });
    await expect(leaked?.query('SELECT 1')).rejects.toThrow(TransactionMisuseError);
  });

  it('serializes two Dbs that share one PGlite, so a query never lands in the other transaction', async () => {
    const first = pgliteDb(t.pg);
    const second = pgliteDb(t.pg);
    await first.query('CREATE TEMP TABLE t_queue (n int)');
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const open = first.transaction(async (tx) => {
      await tx.query('INSERT INTO t_queue VALUES (1)');
      await gate;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    let readDone = false;
    const read = second.query<{ n: number }>('SELECT count(*) AS n FROM t_queue').then((result) => {
      readDone = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readDone).toBe(false);
    release();
    await open;
    expect((await read).rows[0]?.n).toBe(1);
  });
});

describe('readNow', () => {
  it('returns the server time as a Date', async () => {
    const now = await db.transaction((tx) => readNow(tx));
    expect(now).toBeInstanceOf(Date);
    expect(Math.abs(now.getTime() - Date.now())).toBeLessThan(5_000);
  });
});
