// Simultaneous live-play requests (stage 4). Each request opens its own Db, as a function does. On
// Postgres (pnpm test:postgres; CI runs postgres:18-alpine) each Db is a connection of its own, so
// the requests really run at once and only the row locks keep them apart; on PGlite, which has one
// connection, they take turns, and the same checks still hold.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cryptoRng } from '../server/random.js';
import { sweepExperiment } from '../server/sweep.js';
import { createSchemaTestDb, type SchemaTestDb } from './helpers/db.js';
import {
  createExperimentFixture,
  FIXTURE_ANSWERS,
  ParticipantClient,
  randomParticipantEnv,
  rewindInteraction,
  type ExperimentFixture,
  type ParticipantReply,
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

/** `count` players, all matched in pairs, each having seen their initial decision. */
async function matchedPlayers(x: ExperimentFixture, count: number, prefix: string): Promise<ParticipantClient[]> {
  const players: ParticipantClient[] = [];
  for (let i = 0; i < count; i++) {
    const p = client();
    expect((await p.join(x.id, `${prefix}-${i}`)).status).toBe(201);
    expect((await p.quiz([...FIXTURE_ANSWERS])).body.passed).toBe(true);
    players.push(p);
  }
  for (const p of players) await p.lobby();
  for (const p of players) expect((await p.state()).status).toBe(200);
  return players;
}

function ok(reply: ParticipantReply): void {
  expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(500);
}

async function eventCheck(experimentId: string): Promise<Array<{ interaction_id: string; types: string[] }>> {
  const { rows } = await t.db.query<{ interaction_id: string; types: string[]; sequences: number[]; event_seq: number }>(
    `SELECT e.interaction_id, array_agg(e.event_type ORDER BY e.sequence) AS types,
            array_agg(e.sequence ORDER BY e.sequence) AS sequences, i.event_seq
       FROM events e JOIN interactions i ON i.id = e.interaction_id
      WHERE e.experiment_id = $1
      GROUP BY e.interaction_id, i.event_seq`,
    [experimentId],
  );
  for (const row of rows) {
    // Consecutive from 1, and the row's counter is the last one: no event lost or doubled.
    expect(row.sequences).toEqual(row.sequences.map((_, i) => i + 1));
    expect(row.event_seq).toBe(row.sequences.length);
  }
  return rows;
}

describe(`simultaneous play (${process.env.TEST_POSTGRES_URL ? 'Postgres' : 'PGlite'})`, () => {
  it('both players choose at once in ten interactions at once: one reveal each, nothing lost (rule 1)', async () => {
    const x = await createExperimentFixture(t.db);
    const players = await matchedPlayers(x, 20, 'both');
    const replies = await Promise.all(
      players.map(async (p) => {
        const { view } = (await p.state()).body;
        return p.action({ interactionId: view.interactionId, kind: 'initial', actionIndex: 0, chance: 1 });
      }),
    );
    for (const reply of replies) expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    const rows = await eventCheck(x.id);
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(row.types).toEqual(['start', 'initial_choice', 'initial_choice', 'phase']);
  });

  it('state calls and sweeps at once on an interaction both players left: it ends once (rule 7, Q20)', async () => {
    const x = await createExperimentFixture(t.db);
    for (let round = 0; round < 3; round++) {
      const [a, b] = await matchedPlayers(x, 2, `left-${round}`);
      if (!a || !b) throw new Error('two players expected');
      const interactionId = (await a.state()).body.view.interactionId;
      await rewindInteraction(t.db, interactionId, 46);
      await t.db.query('UPDATE experiments SET swept_at = NULL WHERE id = $1', [x.id]);
      const sweeps = [0, 1, 2].map(async () => {
        const db = t.open();
        try {
          return await sweepExperiment(db, x.id, cryptoRng);
        } finally {
          await db.end();
        }
      });
      const [ra, rb, ...swept] = await Promise.all([a.state(), b.state(), ...sweeps]);
      if (!ra || !rb) throw new Error('two replies expected');
      ok(ra);
      ok(rb);
      expect(swept.filter((s) => s.claimed)).toHaveLength(1);
      expect([ra.body.status, rb.body.status]).toEqual(['dropped', 'dropped']);
      const { rows } = await t.db.query<{ types: string[] }>(
        'SELECT array_agg(event_type ORDER BY sequence) AS types FROM events WHERE interaction_id = $1',
        [interactionId],
      );
      expect(rows[0]?.types).toEqual(['start', 'timeout_second_chance', 'timeout_second_chance', 'disconnect', 'disconnect']);
    }
    await eventCheck(x.id);
  });

  it('matching, state calls, actions and sweeps across one experiment at once: no deadlock, no failure', async () => {
    const x = await createExperimentFixture(t.db, { mode: 'single', learning: 1 });
    const players = await matchedPlayers(x, 12, 'mix');
    const extra = await Promise.all(
      Array.from({ length: 4 }, async (_, i) => {
        const p = client();
        await p.join(x.id, `mix-late-${i}`);
        await p.quiz([...FIXTURE_ANSWERS]);
        return p;
      }),
    );
    for (let round = 0; round < 6; round++) {
      await t.db.query('UPDATE experiments SET swept_at = NULL WHERE id = $1', [x.id]);
      const calls = [...players, ...extra].flatMap((p) => [
        p.lobby(),
        p.state().then(async (reply) => {
          ok(reply);
          const v = reply.status === 200 ? reply.body.view : null;
          if (v && v.status === 'in_progress' && v.myAction === null && v.myDecision?.deadline) {
            return p.action({ interactionId: v.interactionId, kind: 'initial', actionIndex: round % 2, chance: 1 });
          }
          return reply;
        }),
      ]);
      for (const reply of await Promise.all(calls)) ok(reply);
    }
    await eventCheck(x.id);
    const { rows } = await t.db.query<{ id: string; seated: number }>(
      `SELECT p.id, count(i.id)::int AS seated FROM participants p
         LEFT JOIN interactions i ON i.status = 'in_progress' AND p.id IN (i.participant1_id, i.participant2_id)
        WHERE p.experiment_id = $1 GROUP BY p.id`,
      [x.id],
    );
    // Nobody is ever in two interactions at once.
    for (const row of rows) expect(row.seated).toBeLessThanOrEqual(1);
    const done = await t.db.query<{ status: string; payment_interaction_id: string | null; completed_interactions: number }>(
      `SELECT status, payment_interaction_id, completed_interactions FROM participants WHERE experiment_id = $1`,
      [x.id],
    );
    for (const p of done.rows) {
      expect(p.status === 'done', JSON.stringify(p)).toBe(p.payment_interaction_id !== null);
      if (p.status === 'done') expect(p.completed_interactions).toBe(2);
    }
  });
});
