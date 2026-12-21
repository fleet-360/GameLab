// Simultaneous participant requests (stage 3). Each request opens its own Db, as a function does.
// On Postgres (pnpm test:postgres; CI runs postgres:18-alpine) each Db is a connection of its own,
// so the requests really run at once and only the locks keep them apart; on PGlite, which has one
// connection, they take turns, and the same checks still hold.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setExperimentStatus } from '../server/handlers/admin-experiments.js';
import { cryptoRng } from '../server/random.js';
import { randomAdminEnv } from './helpers/admin.js';
import { createSchemaTestDb, type SchemaTestDb } from './helpers/db.js';
import {
  createExperimentFixture,
  FIXTURE_ANSWERS,
  ParticipantClient,
  randomParticipantEnv,
  type ExperimentFixture,
} from './helpers/participant.js';

let t: SchemaTestDb;
const env = randomParticipantEnv();
const client = () => new ParticipantClient(() => t.open(), env);

beforeAll(async () => {
  t = await createSchemaTestDb();
});
afterAll(async () => {
  await t.close();
});

async function waitingPlayers(x: ExperimentFixture, count: number): Promise<ParticipantClient[]> {
  const players: ParticipantClient[] = [];
  for (let i = 0; i < count; i++) {
    const p = client();
    expect((await p.join(x.id, `player-${i}`)).status).toBe(201);
    expect((await p.quiz([...FIXTURE_ANSWERS])).body.passed).toBe(true);
    players.push(p);
  }
  return players;
}

describe(`simultaneous requests (${process.env.TEST_POSTGRES_URL ? 'Postgres' : 'PGlite'})`, () => {
  it('joins with one identifier at once: exactly one succeeds, the others get 409 (rule 12)', async () => {
    const x = await createExperimentFixture(t.db);
    for (let round = 0; round < 5; round++) {
      const identifier = `same-${round}`;
      const replies = await Promise.all([0, 1, 2, 3].map(() => client().join(x.id, identifier.toUpperCase())));
      const statuses = replies.map((reply) => reply.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409]);
      for (const reply of replies.filter((r) => r.status === 409)) expect(reply.body.code).toBe('already_joined');
    }
    const { rows } = await t.db.query<{ count: number }>('SELECT count(*)::int AS count FROM participants WHERE experiment_id = $1', [x.id]);
    expect(rows[0]?.count).toBe(5);
  });

  it('joins at the cap at once: exactly the cap succeeds, the others see the experiment full (rule 16)', async () => {
    const x = await createExperimentFixture(t.db, { cap: 3 });
    const replies = await Promise.all(Array.from({ length: 12 }, (_, i) => client().join(x.id, `rush-${i}`)));
    expect(replies.filter((reply) => reply.status === 201)).toHaveLength(3);
    const refused = replies.filter((reply) => reply.status !== 201);
    expect(refused).toHaveLength(9);
    for (const reply of refused) expect([reply.status, reply.body.code]).toEqual([409, 'full']);
    const { rows } = await t.db.query<{ count: number }>('SELECT count(*)::int AS count FROM participants WHERE experiment_id = $1', [x.id]);
    expect(rows[0]?.count).toBe(3);
  });

  it('lobby calls at once never put a participant in two interactions (rule 8)', async () => {
    const x = await createExperimentFixture(t.db);
    const players = await waitingPlayers(x, 12);
    for (let round = 0; round < 3; round++) {
      const replies = await Promise.all(players.map((p) => p.lobby()));
      for (const reply of replies) expect(reply.status).toBe(200);
    }
    const interactions = await t.db.query<{ id: string; participant1_id: string; participant2_id: string }>(
      'SELECT id, participant1_id, participant2_id FROM interactions WHERE experiment_id = $1',
      [x.id],
    );
    const seated = interactions.rows.flatMap((row) => [row.participant1_id, row.participant2_id]);
    expect(new Set(seated).size).toBe(seated.length);
    expect(interactions.rows).toHaveLength(6);
    const participants = await t.db.query<{ id: string; status: string; last_interaction_id: string | null }>(
      'SELECT id, status, last_interaction_id FROM participants WHERE experiment_id = $1',
      [x.id],
    );
    for (const p of participants.rows) {
      const own = interactions.rows.find((row) => row.participant1_id === p.id || row.participant2_id === p.id);
      expect([p.status, p.last_interaction_id]).toEqual(['playing', own?.id]);
    }
    const starts = await t.db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM events WHERE experiment_id = $1 AND event_type = 'start'`,
      [x.id],
    );
    expect(starts.rows[0]?.count).toBe(6);
  });

  it('lobby, session and sweep calls at once leave every participant in one place', async () => {
    const x = await createExperimentFixture(t.db);
    const players = await waitingPlayers(x, 9);
    // Three of them went silent long ago: the sweep, a lobby call or their own session drops them.
    await t.db.query(
      `UPDATE participants SET last_seen_at = now() - interval '6 minutes' WHERE experiment_id = $1 AND identifier IN ('player-0', 'player-1', 'player-2')`,
      [x.id],
    );
    await t.db.query('UPDATE experiments SET swept_at = NULL WHERE id = $1', [x.id]);
    await Promise.all(players.flatMap((p, i) => (i < 3 ? [p.session()] : [p.lobby(), p.lobby(), p.session()])));
    const participants = await t.db.query<{ identifier: string; status: string; drop_reason: string | null }>(
      'SELECT identifier, status, drop_reason FROM participants WHERE experiment_id = $1 ORDER BY identifier',
      [x.id],
    );
    for (const p of participants.rows.slice(0, 3)) expect([p.status, p.drop_reason]).toEqual(['dropped', 'left_while_waiting']);
    const interactions = await t.db.query<{ participant1_id: string; participant2_id: string }>(
      'SELECT participant1_id, participant2_id FROM interactions WHERE experiment_id = $1',
      [x.id],
    );
    const seated = interactions.rows.flatMap((row) => [row.participant1_id, row.participant2_id]);
    expect(new Set(seated).size).toBe(seated.length);
    const playing = participants.rows.filter((p) => p.status === 'playing');
    expect(playing).toHaveLength(seated.length);
  });

  it('closing the experiment while participants join and match: no deadlock, and nothing fails', async () => {
    const x = await createExperimentFixture(t.db);
    const players = await waitingPlayers(x, 6);
    // The handler itself, on a connection of its own: the pipeline's session check is tested elsewhere.
    const close = setExperimentStatus(
      { params: { id: x.id }, query: new URLSearchParams(), body: { status: 'closed' }, headers: new Headers() },
      { db: t.open(), env: randomAdminEnv(), session: { id: 'test', expiresAt: new Date(Date.now() + 60_000) }, rng: cryptoRng },
    );
    const joins = Array.from({ length: 8 }, (_, i) => client().join(x.id, `closing-${i}`));
    const [closed, ...replies] = await Promise.all([close, ...joins, ...players.map((p) => p.lobby())]);
    expect(closed.status).toBe(200);
    for (const reply of replies) {
      expect(reply.status === 201 || reply.status === 200 || reply.body.code === 'experiment_closed', JSON.stringify(reply.body)).toBe(true);
    }
    // After the close, nobody joins and nobody is matched (Q6).
    expect((await client().join(x.id, 'after-close')).body.code).toBe('experiment_closed');
    const before = await t.db.query<{ count: number }>('SELECT count(*)::int AS count FROM interactions WHERE experiment_id = $1', [x.id]);
    await Promise.all(players.map((p) => p.lobby()));
    const after = await t.db.query<{ count: number }>('SELECT count(*)::int AS count FROM interactions WHERE experiment_id = $1', [x.id]);
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
  });

  it("one participant's simultaneous quiz answers are taken one at a time (rule 10)", async () => {
    const x = await createExperimentFixture(t.db);
    const p = client();
    await p.join(x.id, 'eager');
    const replies = await Promise.all([p.quiz([...FIXTURE_ANSWERS]), p.quiz([...FIXTURE_ANSWERS])]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const failing = client();
    await failing.join(x.id, 'unlucky');
    const both = await Promise.all([failing.quiz([0, 0]), failing.quiz([0, 0])]);
    expect(both.map((reply) => reply.body.attempt).sort()).toEqual([1, 2]);
    expect((await failing.session()).body).toMatchObject({ status: 'excluded', reason: 'quiz_failed' });
  });
});
