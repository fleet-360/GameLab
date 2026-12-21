// The engine's interaction rows and events map one to one onto db/migrations: every state the reducer
// produces is written with the columns stage 4 will write, every event is inserted as the engine
// built it, the database's checks accept them all, and they read back unchanged. Runs on PGlite in
// pnpm test, and on a Postgres server in pnpm test:postgres (postgres:18-alpine in CI).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MUTABLE_COLUMNS, type InteractionState } from '../src/engine/index.js';
import type { EventRow, InteractionRow, Mode } from '../src/engine/types.js';
import type { Queryable, SqlParam } from '../server/db/index.js';
import { createSchemaTestDb, type SchemaTestDb } from './helpers/db.js';
import { ASYMMETRIC, PD, sec, values } from './helpers/engine.js';
import { Play, reveal, type PlayOptions } from './helpers/play.js';

/** Every column the engine sets when it creates an interaction: all but the generated ones and updated_at. */
const INSERT_COLUMNS = Object.keys(new Play().initial) as Array<keyof InteractionState>;

const EVENT_COLUMNS = [
  'experiment_id',
  'interaction_id',
  'participant_id',
  'event_type',
  'action_index',
  'is_timeout',
  'seen_at',
  'decision_ms',
  'sequence',
  'occurred_at',
  'recorded_at',
  'metadata',
] as const satisfies ReadonlyArray<keyof EventRow>;

function params(row: object, columns: readonly string[]): SqlParam[] {
  return columns.map((column) => {
    const value = (row as Record<string, unknown>)[column];
    if (value === null || value instanceof Date || ['string', 'number', 'boolean'].includes(typeof value)) return value as SqlParam;
    return JSON.stringify(value);
  });
}

async function insertEvents(tx: Queryable, events: readonly EventRow[]): Promise<void> {
  const placeholders = EVENT_COLUMNS.map((column, i) => `$${i + 1}${column === 'metadata' ? '::jsonb' : ''}`).join(', ');
  for (const event of events) {
    await tx.query(`insert into events (${EVENT_COLUMNS.join(', ')}) values (${placeholders})`, params(event, EVENT_COLUMNS));
  }
}

describe('the engine on the schema', () => {
  let t: SchemaTestDb;
  const experiment: Partial<Record<Mode, string>> = {};
  const players: Partial<Record<Mode, [string, string]>> = {};

  beforeAll(async () => {
    t = await createSchemaTestDb();
    const { db } = t;
    const insert = async (sql: string, values: SqlParam[] = []): Promise<string> => {
      const { rows } = await db.query<{ id: string }>(sql, values);
      const id = rows[0]?.id;
      if (id === undefined) throw new Error(`no id from: ${sql}`);
      return id;
    };
    const game = await insert(
      `insert into games (title, actions1, actions2, payoffs) values ('Engine', array['a','b','c'], array['a','b','c','d'], $1::jsonb) returning id`,
      [JSON.stringify(ASYMMETRIC.payoffs)],
    );
    await db.query(`update games set status = 'approved', approved_at = now() where id = $1`, [game]);
    for (const mode of ['reactive', 'single'] as const) {
      const e = await insert(
        `insert into experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion, identifier_label)
          values ($1, $2, 3, 30, $3, 0.1, 'id') returning id`,
        [game, `Engine ${mode}`, mode],
      );
      const w = await insert(
        `insert into participation_windows (experiment_id, window_index, join_opens_at, join_closes_at, session_ends_at)
          values ($1, 0, now(), now() + interval '15 min', now() + interval '75 min') returning id`,
        [e],
      );
      const addPlayer = (identifier: string): Promise<string> =>
        insert(`insert into participants (experiment_id, window_id, identifier) values ($1, $2, $3) returning id`, [e, w, identifier]);
      experiment[mode] = e;
      players[mode] = [await addPlayer('one'), await addPlayer('two')];
    }
  });

  afterAll(async () => {
    await t.close();
  });

  /** A play on this database's rows, in its own new interaction. */
  function play(options: PlayOptions = {}): Play {
    const mode = options.mode ?? 'reactive';
    const [p1, p2] = players[mode] ?? [];
    const e = experiment[mode];
    if (p1 === undefined || p2 === undefined || e === undefined) throw new Error('fixtures missing');
    return new Play({ ...options, ids: { interaction: randomUUID(), experiment: e, p1, p2 } });
  }

  /** Writes the play as stage 4 will: the match in one transaction, then each reducer call in its own. */
  async function persist(p: Play): Promise<void> {
    await t.db.transaction(async (tx) => {
      const placeholders = INSERT_COLUMNS.map((_, i) => `$${i + 1}`).join(', ');
      await tx.query(`insert into interactions (${INSERT_COLUMNS.join(', ')}) values (${placeholders})`, params(p.initial, INSERT_COLUMNS));
      await insertEvents(tx, [p.startEvent]);
    });
    const sets = MUTABLE_COLUMNS.map((column, i) => `${column} = $${i + 2}`).join(', ');
    for (const step of p.history) {
      await t.db.transaction(async (tx) => {
        await tx.query(`update interactions set ${sets} where id = $1`, [step.state.id, ...params(step.state, MUTABLE_COLUMNS)]);
        await insertEvents(tx, step.events);
      });
    }
  }

  /** Reads the play back and compares it with the engine's own values. */
  async function expectStored(p: Play): Promise<void> {
    const { rows } = await t.db.query<InteractionRow>(`select * from interactions where id = $1`, [p.state.id]);
    const row = rows[0];
    expect(row).toBeDefined();
    if (row === undefined) return;
    const stored = Object.fromEntries(INSERT_COLUMNS.map((column) => [column, row[column]]));
    expect(stored).toEqual(p.state);
    expect(row.pair_id).toBe([p.ids.p1, p.ids.p2].sort().join('_'));
    expect(row.interaction_number).toBe(Math.min(p.state.participant1_interaction_number, p.state.participant2_interaction_number));
    expect(row.is_test).toBe(p.state.participant1_is_test && p.state.participant2_is_test);
    const events = await t.db.query<EventRow>(
      `select ${EVENT_COLUMNS.join(', ')} from events where interaction_id = $1 order by sequence`,
      [p.state.id],
    );
    expect(events.rows).toEqual(p.events);
  }

  async function roundTrip(p: Play): Promise<void> {
    await persist(p);
    await expectStored(p);
  }

  it('sets exactly the interactions columns the database does not generate, and every events column but id', async () => {
    const columns = async (table: string): Promise<string[]> => {
      const { rows } = await t.db.query<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = current_schema() and table_name = $1 and is_generated = 'NEVER' order by column_name`,
        [table],
      );
      return rows.map((r) => r.column_name);
    };
    // updated_at has a default and a trigger; the engine never sets it.
    expect([...INSERT_COLUMNS].sort()).toEqual((await columns('interactions')).filter((c) => c !== 'updated_at'));
    expect(Object.keys(new Play().startEvent).sort()).toEqual((await columns('events')).filter((c) => c !== 'id'));
    expect([...EVENT_COLUMNS].sort()).toEqual(Object.keys(new Play().startEvent).sort());
    for (const column of MUTABLE_COLUMNS) expect(INSERT_COLUMNS).toContain(column);
  });

  it('a reactive interaction with changes, completed with negative points', async () => {
    const p = play({ game: ASYMMETRIC });
    reveal(p, 1, 2, 3);
    p.poll(1, sec(3));
    p.change(1, 1, sec(4));
    p.poll(2, sec(5));
    p.change(2, 0, sec(6));
    p.poll(1, sec(7));
    p.keep(1, sec(8));
    expect(p.state).toMatchObject({ status: 'completed', final_payoff1: '10', final_payoff2: '-1' });
    await roundTrip(p);
  });

  it('turn timeouts, a stale click, and a late click refused', async () => {
    const p = play();
    reveal(p, 1);
    p.poll(1, sec(3));
    p.poll(2, sec(34)); // role 1 timed out at 33 s: the turn passes
    p.act({ type: 'keep', role: 1, version: 0 }, sec(35)); // refused: not their turn
    p.poll(2, sec(64) + 1); // role 2 timed out at 64 s: the end
    expect(p.types.slice(4)).toEqual(['timeout', 'phase', 'timeout', 'end']);
    await roundTrip(p);
  });

  it('one-shot mode with a second chance', async () => {
    const p = play({ mode: 'single', game: ASYMMETRIC });
    p.poll(1, 0);
    p.poll(2, 0);
    p.choose(1, 2, sec(3));
    p.poll(2, sec(31));
    p.choose(2, 3, sec(40));
    expect(p.state.status).toBe('completed');
    await roundTrip(p);
  });

  it('both chances missed by both players: excluded, missed_both_chances', async () => {
    const p = play();
    p.poll(1, 0);
    p.poll(2, 0);
    p.poll(1, sec(31));
    p.poll(2, sec(31));
    p.poll(1, sec(50));
    p.poll(2, sec(50));
    p.clock(sec(62));
    expect(p.state).toMatchObject({ status: 'incomplete', end_reason: 'missed_both_chances' });
    await roundTrip(p);
  });

  it('both players dropped, with different reasons (Q20)', async () => {
    const p = play({ decisionSeconds: 60 });
    p.poll(2, 0);
    p.clock(sec(50));
    expect(p.outcomes).toEqual({ 1: { kind: 'dropped', reason: 'turn_not_seen' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
    await roundTrip(p);
  });

  it('a chain applied by one late sweep, a first deadline recorded after a dropout, and the unseen second chance after it', async () => {
    const chain = play({ decisionSeconds: 10 });
    reveal(chain, 2);
    chain.clock(sec(200));
    await roundTrip(chain);

    const after = play({ decisionSeconds: 60 });
    after.poll(1, 0);
    after.poll(2, 0);
    after.poll(1, sec(30));
    after.clock(sec(65));
    expect(after.types.slice(1)).toEqual(['disconnect', 'timeout_second_chance']);
    await roundTrip(after);

    const unseen = play({ decisionSeconds: 60 });
    unseen.poll(1, 0);
    unseen.poll(2, 0);
    unseen.poll(1, sec(30));
    unseen.clock(sec(106)); // role 1's second chance, never shown: silent from 70 s, after ended_at (40 s)
    expect(unseen.types.slice(1)).toEqual(['disconnect', 'timeout_second_chance', 'disconnect']);
    expect(unseen.events.at(-1)).toMatchObject({ occurred_at: new Date(unseen.initial.started_at.getTime() + sec(70)), metadata: { reason: 'no_heartbeat' } });
    await roundTrip(unseen);
  });

  it('the first-mover draw in the phase metadata, and a change event\'s previous action', async () => {
    const p = play({ game: PD });
    p.poll(1, 0);
    p.poll(2, 0);
    p.choose(1, 0, sec(1));
    p.choose(2, 1, sec(2), values(0.623456789));
    p.change(2, 0, sec(3));
    await roundTrip(p);
    const { rows } = await t.db.query<{ metadata: object }>(`select metadata from events where interaction_id = $1 and event_type in ('phase', 'change') order by sequence`, [p.state.id]);
    expect(rows.map((r) => r.metadata)).toEqual([
      { phase: 'turn', first_mover: 2, current_turn: 2, draw: 0.623456789 },
      { phase: 'turn', previous: 1 },
      { phase: 'turn', current_turn: 1 },
    ]);
  });
});
