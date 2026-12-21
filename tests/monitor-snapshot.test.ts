// The monitor reads every figure from one snapshot (pnpm test:postgres; CI: postgres:18-alpine).
// A participant joins on another connection between the monitor's count by status and its list of
// entering participants. Under READ COMMITTED the list would show the newcomer while the count
// did not; in the monitor's REPEATABLE READ transaction both leave them out, and the next call
// shows them in both. PGlite has one connection, so nothing can commit mid-transaction there:
// without $TEST_POSTGRES_URL this file is skipped.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db, Tx } from '../server/db/index.js';
import { experimentMonitor } from '../server/handlers/admin-monitor.js';
import type { AdminDeps } from '../server/handlers/types.js';
import { cryptoRng } from '../server/random.js';
import type { ExperimentMonitor } from '../src/lib/api-types.js';
import { createSchemaTestDb, type SchemaTestDb } from './helpers/db.js';
import { createExperimentFixture, ParticipantClient, randomParticipantEnv } from './helpers/participant.js';

const onPostgres = Boolean(process.env.TEST_POSTGRES_URL);
let t: SchemaTestDb;
const env = randomParticipantEnv();

beforeAll(async () => {
  if (onPostgres) t = await createSchemaTestDb();
});
afterAll(async () => {
  if (onPostgres) await t.close();
});

/** A Db whose transactions run `between` once, right after the first query matching `after`. */
function interrupted(db: Db, after: RegExp, between: () => Promise<void>): Db {
  let done = false;
  const wrap = (tx: Tx): Tx => ({
    exec: (sql) => tx.exec(sql),
    query: async (sql, params) => {
      const result = await tx.query(sql, params);
      if (!done && after.test(sql)) {
        done = true;
        await between();
      }
      return result;
    },
  } as Tx);
  return {
    query: db.query.bind(db),
    transaction: (fn, options) => db.transaction((tx) => fn(wrap(tx)), options),
  };
}

async function monitor(db: Db, id: string): Promise<ExperimentMonitor> {
  const deps = { db, env: {}, rng: cryptoRng, session: {} } as unknown as AdminDeps;
  const result = await experimentMonitor({ params: { id }, query: new URLSearchParams(), body: undefined, headers: new Headers() }, deps);
  expect(result.status).toBe(200);
  return result.body as ExperimentMonitor;
}

describe.skipIf(!onPostgres)('the monitor on Postgres', () => {
  it('takes every figure from one snapshot, whatever commits while it reads', async () => {
    const x = await createExperimentFixture(t.db);
    const first = new ParticipantClient(() => t.open(), env);
    expect((await first.join(x.id, 'snap-1')).status).toBe(201);

    const newcomer = new ParticipantClient(() => t.open(), env);
    const db = interrupted(t.db, /GROUP BY 1, 2/, async () => {
      expect((await newcomer.join(x.id, 'snap-2')).status).toBe(201);
    });
    const during = await monitor(db, x.id);
    expect(during.participants.entering).toBe(1);
    expect(during.participants.total).toBe(1);
    expect(during.entering.map((e) => e.identifier)).toEqual(['snap-1']);
    expect(during.cap.used).toBe(1);
    expect(during.windows[0]?.participant_count).toBe(1);

    const after = await monitor(t.db, x.id);
    expect(after.participants.entering).toBe(2);
    expect(after.entering.map((e) => e.identifier).sort()).toEqual(['snap-1', 'snap-2']);
  });
});
