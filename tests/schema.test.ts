// The integrity rules the database enforces on its own (constraints, triggers and generated columns
// in db/migrations), checked against a fresh database with every migration applied: PGlite in
// pnpm test, and a Postgres server in pnpm test:postgres (postgres:18-alpine in CI).
// Each top-level describe has its own database, and its tests run in order and build on each other:
// a check reuses the rows that earlier checks created or changed, so run the file as a whole.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClosableDb, Queryable, SqlParam } from '../server/db/index.js';
import { createSchemaTestDb, sqlState, type SchemaTestDb } from './helpers/db.js';

interface IdRow {
  id: string;
}

interface InteractionExportRow {
  status: string;
  initial_action1: string | null;
  final_action2: string | null;
  window_index: number;
}

interface EventExportRow {
  interaction_id: string;
  interaction_number: number;
  participant_id: string | null;
  event_type: string;
  action_label: string | null;
  participant_interaction_number: number | null;
  participant_is_test: boolean | null;
}

// Characters an identifier must not contain, built from their code points so that none of them
// appears in this file as itself.
const TAB = String.fromCodePoint(0x09);
const NEWLINE = String.fromCodePoint(0x0a);
const DEL = String.fromCodePoint(0x7f);
const NEXT_LINE = String.fromCodePoint(0x85);
const NO_BREAK_SPACE = String.fromCodePoint(0xa0);
const SOFT_HYPHEN = String.fromCodePoint(0xad);
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);
const RIGHT_TO_LEFT_MARK = String.fromCodePoint(0x200f);
const LINE_SEPARATOR = String.fromCodePoint(0x2028);
const RIGHT_TO_LEFT_OVERRIDE = String.fromCodePoint(0x202e);
const IDEOGRAPHIC_SPACE = String.fromCodePoint(0x3000);
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);

/** The first row of a result; a query that returns no row fails the test. */
async function one<R>(db: Queryable, sql: string, params: readonly SqlParam[] = []): Promise<R> {
  const { rows } = await db.query<R>(sql, params);
  const row = rows[0];
  if (row === undefined) throw new Error(`No row returned by: ${sql}`);
  return row;
}

/** The query succeeds. */
async function expectOk(query: Promise<unknown>): Promise<void> {
  await expect(query).resolves.toBeDefined();
}

/** The query fails with exactly this SQLSTATE. */
async function expectError(query: Promise<unknown>, code: string): Promise<void> {
  let failed = false;
  let error: unknown;
  try {
    await query;
  } catch (e) {
    failed = true;
    error = e;
  }
  expect(failed, `expected SQLSTATE ${code}, but the query succeeded`).toBe(true);
  expect(sqlState(error), error instanceof Error ? error.message : String(error)).toBe(code);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('schema', () => {
  let t: SchemaTestDb;
  let db: ClosableDb;

  // Rows that later checks reuse, in the order the checks create them.
  let game: IdRow;
  let g2: IdRow;
  let exp: IdRow & { participant_cap: number };
  let win: [IdRow, IdRow, IdRow];
  let exp2: IdRow;
  let winB: IdRow;
  let pA: IdRow;
  let pB: IdRow;
  let pC: IdRow;
  let it1: IdRow & { pair_id: string; interaction_number: number; is_test: boolean };
  let it2: IdRow & { pair_id: string; is_test: boolean };
  let it3: IdRow;

  beforeAll(async () => {
    t = await createSchemaTestDb();
    db = t.db;
  });

  afterAll(async () => {
    await t.close();
  });

  describe('1. Migrations', () => {
    it('schema_migrations has 0001_games ... 0005_admin_auth', async () => {
      const { rows } = await db.query<{ name: string }>('select name from schema_migrations order by name');
      expect(rows.map((row) => row.name)).toEqual([
        '0001_games',
        '0002_experiments',
        '0003_participants',
        '0004_interactions',
        '0005_admin_auth',
      ]);
    });
  });

  describe('2. Games and questions', () => {
    beforeAll(async () => {
      game = await one<IdRow>(
        db,
        `insert into games (title, actions1, actions2, payoffs)
          values ('PD', array['שיתוף פעולה','בגידה'], array['שיתוף פעולה','בגידה'],
          '[{"a1":0,"a2":0,"p1":3,"p2":3},{"a1":0,"a2":1,"p1":1,"p2":4},{"a1":1,"a2":0,"p1":4,"p2":1},{"a1":1,"a2":1,"p1":2,"p2":2}]')
          returning id, updated_at`,
      );
    });

    it('insert questions for draft game', async () => {
      const sql = `insert into comprehension_questions (game_id, position, question, options, correct_index)
        values ($1, 0, 'q1', array['a','b'], 1), ($1, 1, 'q2', array['a','b','c'], 2)`;
      await expectOk(db.query(sql, [game.id]));
    });

    it('correct_index out of range', async () => {
      const sql = `insert into comprehension_questions (game_id, position, question, options, correct_index)
        values ($1, 2, 'q3', array['a','b'], 2)`;
      await expectError(db.query(sql, [game.id]), '23514');
    });

    it('swap question positions in one transaction (deferred unique)', async () => {
      const sql = `
        with s as (select id, position from comprehension_questions where game_id = $1)
        update comprehension_questions q set position = 1 - s.position from s where q.id = s.id`;
      await expectOk(db.query(sql, [game.id]));
    });

    it('experiment on a draft game', async () => {
      const sql = `insert into experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion, identifier_label)
        values ($1, 'x', 2, 30, 'reactive', 0.1, 'id')`;
      await expectError(db.query(sql, [game.id]), '23514');
    });

    it('returned without note', async () => {
      await expectError(db.query(`update games set status = 'returned' where id = $1`, [game.id]), '23514');
    });

    it('approved without approved_at', async () => {
      await expectError(db.query(`update games set status = 'approved' where id = $1`, [game.id]), '23514');
    });

    it('approve game', async () => {
      await expectOk(db.query(`update games set status = 'approved', approved_at = now() where id = $1`, [game.id]));
    });

    it('edit approved game title', async () => {
      await expectError(db.query(`update games set title = 'other' where id = $1`, [game.id]), '23001');
    });

    it('un-approve approved game', async () => {
      const sql = `update games set status = 'draft', approved_at = null where id = $1`;
      await expectError(db.query(sql, [game.id]), '23001');
    });

    it('add question to approved game', async () => {
      const sql = `insert into comprehension_questions (game_id, position, question, options, correct_index)
        values ($1, 5, 'q', array['a','b'], 0)`;
      await expectError(db.query(sql, [game.id]), '23001');
    });

    it('edit question of approved game', async () => {
      const sql = `update comprehension_questions set question = 'zz' where game_id = $1`;
      await expectError(db.query(sql, [game.id]), '23001');
    });

    it('delete question of approved game', async () => {
      await expectError(db.query(`delete from comprehension_questions where game_id = $1`, [game.id]), '23001');
    });

    it('actions1 with 1 action', async () => {
      const sql = `insert into games (title, actions1, actions2) values ('t', array['a'], array['a','b'])`;
      await expectError(db.query(sql), '23514');
    });

    it('actions2 with 5 actions', async () => {
      const sql = `insert into games (title, actions1, actions2) values ('t', array['a','b'], array['a','b','c','d','e'])`;
      await expectError(db.query(sql), '23514');
    });

    it('delete unused approved game (cascade questions)', async () => {
      // Deleting an approved game that no experiment uses still cascades to its questions.
      g2 = await one<IdRow>(
        db,
        `insert into games (title, actions1, actions2) values ('G2', array['a','b'], array['a','b']) returning id`,
      );
      await db.query(
        `insert into comprehension_questions (game_id, position, question, options, correct_index)
          values ($1, 0, 'q', array['a','b'], 0)`,
        [g2.id],
      );
      await db.query(`update games set status = 'approved', approved_at = now() where id = $1`, [g2.id]);
      await expectOk(db.query(`delete from games where id = $1`, [g2.id]));
    });

    it('questions cascaded', async () => {
      const left = await one<{ n: number }>(
        db,
        `select count(*)::int as n from comprehension_questions where game_id = $1`,
        [g2.id],
      );
      expect(left.n).toBe(0);
    });
  });

  describe('3. Experiments and windows', () => {
    it('participant_cap default 60', async () => {
      exp = await one<typeof exp>(
        db,
        `insert into experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion, identifier_label)
          values ($1, 'Exp A', 2, 30, 'reactive', 0.1, 'מספר סטודנט') returning id, participant_cap`,
        [game.id],
      );
      expect(exp.participant_cap).toBe(60);
    });

    it('learning_interactions 6', async () => {
      const sql = `insert into experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion, identifier_label)
        values ($1, 'x', 6, 30, 'reactive', 0.1, 'id')`;
      await expectError(db.query(sql, [game.id]), '23514');
    });

    it('mode one_shot (values are reactive|single)', async () => {
      const sql = `insert into experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion, identifier_label)
        values ($1, 'x', 2, 30, 'one_shot', 0.1, 'id')`;
      await expectError(db.query(sql, [game.id]), '23514');
    });

    it('delete game used by an experiment', async () => {
      await expectError(db.query(`delete from games where id = $1`, [game.id]), '23503');
    });

    it('three windows', async () => {
      const addWindow = (i: number): Promise<IdRow> =>
        one<IdRow>(
          db,
          `insert into participation_windows (experiment_id, window_index, join_opens_at, join_closes_at, session_ends_at)
            values ($1, $2, now() + make_interval(hours => $2::int), now() + make_interval(hours => $2::int, mins => 15), now() + make_interval(hours => $2::int, mins => 75)) returning id`,
          [exp.id, i],
        );
      win = [await addWindow(0), await addWindow(1), await addWindow(2)];
      expect(new Set(win.map((w) => w.id)).size).toBe(3);
    });

    it('fourth window', async () => {
      const sql = `insert into participation_windows (experiment_id, window_index, join_opens_at, join_closes_at, session_ends_at)
        values ($1, 3, now(), now() + interval '15 min', now() + interval '75 min')`;
      await expectError(db.query(sql, [exp.id]), '23514');
    });

    it('window closes before it opens', async () => {
      const sql = `insert into participation_windows (experiment_id, window_index, join_opens_at, join_closes_at, session_ends_at)
        values ($1, 0, now(), now() - interval '1 min', now())`;
      await expectError(db.query(sql, [exp.id]), '23514');
    });
  });

  describe('4. Participants', () => {
    beforeAll(async () => {
      // A second experiment with one window, for the checks across experiments.
      exp2 = await one<IdRow>(
        db,
        `insert into experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion, identifier_label)
          values ($1, 'Exp B', 1, 20, 'single', 0.2, 'id') returning id`,
        [game.id],
      );
      winB = await one<IdRow>(
        db,
        `insert into participation_windows (experiment_id, window_index, join_opens_at, join_closes_at, session_ends_at)
          values ($1, 0, now(), now() + interval '15 min', now() + interval '75 min') returning id`,
        [exp2.id],
      );
    });

    const addP = (ident: string, e = exp.id, w = win[0].id): Promise<IdRow> =>
      one<IdRow>(db, `insert into participants (experiment_id, window_id, identifier) values ($1, $2, $3) returning id`, [
        e,
        w,
        ident,
      ]);

    it('identifier not normalised (case)', async () => {
      const sql = `insert into participants (experiment_id, window_id, identifier) values ($1, $2, 'Abc')`;
      await expectError(db.query(sql, [exp.id, win[0].id]), '23514');
    });

    it('identifier not normalised (spaces)', async () => {
      const sql = `insert into participants (experiment_id, window_id, identifier) values ($1, $2, ' abc')`;
      await expectError(db.query(sql, [exp.id, win[0].id]), '23514');
    });

    it('empty identifier', async () => {
      const sql = `insert into participants (experiment_id, window_id, identifier) values ($1, $2, '')`;
      await expectError(db.query(sql, [exp.id, win[0].id]), '23514');
    });

    it('three participants', async () => {
      pA = await addP('student-1');
      pB = await addP('student-2');
      pC = await addP('student-3', exp.id, win[1].id);
      expect(new Set([pA.id, pB.id, pC.id]).size).toBe(3);
    });

    it('same identifier, same window', async () => {
      const sql = `insert into participants (experiment_id, window_id, identifier) values ($1, $2, 'student-1')`;
      await expectError(db.query(sql, [exp.id, win[0].id]), '23505');
    });

    it('same identifier, other window of same experiment', async () => {
      const sql = `insert into participants (experiment_id, window_id, identifier) values ($1, $2, 'student-1')`;
      await expectError(db.query(sql, [exp.id, win[2].id]), '23505');
    });

    it('same identifier in another experiment', async () => {
      const sql = `insert into participants (experiment_id, window_id, identifier) values ($1, $2, 'student-1')`;
      await expectOk(db.query(sql, [exp2.id, winB.id]));
    });

    it('window of another experiment', async () => {
      const sql = `insert into participants (experiment_id, window_id, identifier) values ($1, $2, 'student-9')`;
      await expectError(db.query(sql, [exp.id, winB.id]), '23503');
    });

    it('excluded without reason', async () => {
      await expectError(db.query(`update participants set status = 'excluded' where id = $1`, [pA.id]), '23514');
    });

    it('dropped with wrong reason', async () => {
      const sql = `update participants set status = 'dropped', drop_reason = 'quiz_failed' where id = $1`;
      await expectError(db.query(sql, [pA.id]), '23514');
    });

    it('done without payment', async () => {
      await expectError(db.query(`update participants set status = 'done' where id = $1`, [pA.id]), '23514');
    });

    it('last partner from another experiment', async () => {
      const sql = `update participants set last_partner_id = (select id from participants where experiment_id = $2 limit 1) where id = $1`;
      await expectError(db.query(sql, [pA.id, exp2.id]), '23503');
    });
  });

  describe('5. Comprehension attempts', () => {
    it('attempt 1 (failed)', async () => {
      const sql = `insert into comprehension_attempts (participant_id, attempt_number, answers, correct_count, question_count, passed)
        values ($1, 1, '[]', 1, 2, false)`;
      await expectOk(db.query(sql, [pA.id]));
    });

    it('attempt marked passed with a wrong answer', async () => {
      const sql = `insert into comprehension_attempts (participant_id, attempt_number, answers, correct_count, question_count, passed)
        values ($1, 2, '[]', 1, 2, true)`;
      await expectError(db.query(sql, [pA.id]), '23514');
    });

    it('attempt 2 (passed)', async () => {
      const sql = `insert into comprehension_attempts (participant_id, attempt_number, answers, correct_count, question_count, passed)
        values ($1, 2, '[]', 2, 2, true)`;
      await expectOk(db.query(sql, [pA.id]));
    });

    it('attempt 3', async () => {
      const sql = `insert into comprehension_attempts (participant_id, attempt_number, answers, correct_count, question_count, passed)
        values ($1, 3, '[]', 2, 2, true)`;
      await expectError(db.query(sql, [pA.id]), '23514');
    });

    it('attempt 2 twice', async () => {
      const sql = `insert into comprehension_attempts (participant_id, attempt_number, answers, correct_count, question_count, passed)
        values ($1, 2, '[]', 2, 2, true)`;
      await expectError(db.query(sql, [pA.id]), '23505');
    });

    it('edit an attempt', async () => {
      const sql = `update comprehension_attempts set passed = true where participant_id = $1 and attempt_number = 1`;
      await expectError(db.query(sql, [pA.id]), '23001');
    });
  });

  describe('6. Interactions', () => {
    it('generated interaction_number/is_test', async () => {
      it1 = await one<typeof it1>(
        db,
        `insert into interactions (experiment_id, participant1_id, participant2_id,
            participant1_interaction_number, participant1_is_test, participant2_interaction_number, participant2_is_test,
            mode, decision_seconds, p1_opened_at, p2_opened_at)
          values ($1, $2, $3, 1, false, 3, true, 'reactive', 30, now(), now())
          returning id, pair_id, interaction_number, is_test`,
        [exp.id, pA.id, pB.id],
      );
      expect(it1.interaction_number).toBe(1);
      expect(it1.is_test).toBe(false);
    });

    it('pair_id stable when roles swap', async () => {
      it2 = await one<typeof it2>(
        db,
        `insert into interactions (experiment_id, participant1_id, participant2_id,
            participant1_interaction_number, participant1_is_test, participant2_interaction_number, participant2_is_test, mode, decision_seconds)
          values ($1, $2, $3, 3, true, 3, true, 'reactive', 30) returning id, pair_id, is_test`,
        [exp.id, pB.id, pA.id],
      );
      expect(it2.pair_id).toBe(it1.pair_id);
    });

    it('is_test when both test', () => {
      expect(it2.is_test).toBe(true);
    });

    it('same participant twice', async () => {
      const sql = `insert into interactions (experiment_id, participant1_id, participant2_id, participant1_interaction_number, participant1_is_test, participant2_interaction_number, participant2_is_test, mode, decision_seconds)
        values ($1, $2, $2, 1, false, 1, false, 'reactive', 30)`;
      await expectError(db.query(sql, [exp.id, pA.id]), '23514');
    });

    it('participant of another experiment', async () => {
      const sql = `insert into interactions (experiment_id, participant1_id, participant2_id, participant1_interaction_number, participant1_is_test, participant2_interaction_number, participant2_is_test, mode, decision_seconds)
        values ($1, $2, (select id from participants where experiment_id = $3 limit 1), 1, false, 1, false, 'reactive', 30)`;
      await expectError(db.query(sql, [exp.id, pA.id, exp2.id]), '23503');
    });

    it('pair_id cannot be written', async () => {
      await expectError(db.query(`update interactions set pair_id = 'x' where id = $1`, [it1.id]), '428C9');
    });

    it('deadline before seen', async () => {
      await expectError(db.query(`update interactions set p1_deadline = now() where id = $1`, [it1.id]), '23514');
    });

    it('seen + deadline', async () => {
      const sql = `update interactions set p1_seen_at = now(), p1_deadline = now() + interval '30 seconds' where id = $1`;
      await expectOk(db.query(sql, [it1.id]));
    });

    it('turn phase without first mover', async () => {
      await expectError(db.query(`update interactions set phase = 'turn' where id = $1`, [it1.id]), '23514');
    });

    it('completed without result', async () => {
      const sql = `update interactions set status = 'completed', phase = 'completed', ended_at = now() where id = $1`;
      await expectError(db.query(sql, [it1.id]), '23514');
    });

    it('incomplete without end_reason', async () => {
      const sql = `update interactions set status = 'incomplete', phase = 'cancelled', ended_at = now() where id = $1`;
      await expectError(db.query(sql, [it1.id]), '23514');
    });

    it('in progress with ended_at', async () => {
      await expectError(db.query(`update interactions set ended_at = now() where id = $1`, [it1.id]), '23514');
    });

    it('single mode with a first mover', async () => {
      it3 = await one<IdRow>(
        db,
        `insert into interactions (experiment_id, participant1_id, participant2_id, participant1_interaction_number, participant1_is_test, participant2_interaction_number, participant2_is_test, mode, decision_seconds)
          values ($1, $2, $3, 1, false, 1, false, 'single', 30) returning id`,
        [exp.id, pA.id, pC.id],
      );
      await expectError(db.query(`update interactions set first_mover = 1 where id = $1`, [it3.id]), '23514');
    });

    it('complete an interaction', async () => {
      const sql = `update interactions set initial_action1_index = 0, initial_action2_index = 1, current_action1_index = 0, current_action2_index = 1,
        final_action1_index = 0, final_action2_index = 1, final_payoff1 = 1, final_payoff2 = 4, status = 'completed', phase = 'completed', ended_at = now() where id = $1`;
      await expectOk(db.query(sql, [it3.id]));
    });

    it('last interaction from another experiment', async () => {
      const sql = `update participants set last_interaction_id = $1 where id = (select id from participants where experiment_id = $2 limit 1)`;
      await expectError(db.query(sql, [it1.id, exp2.id]), '23503');
    });

    it('participant done with payment', async () => {
      const sql = `update participants set status = 'done', payment_interaction_id = $2, payment_amount = 0.4, completed_interactions = 3 where id = $1`;
      await expectOk(db.query(sql, [pC.id, it3.id]));
    });
  });

  describe('7. Events', () => {
    it('start event (no participant)', async () => {
      const sql = `insert into events (experiment_id, interaction_id, event_type, sequence, occurred_at) values ($1, $2, 'start', 1, now())`;
      await expectOk(db.query(sql, [exp.id, it1.id]));
    });

    it('duplicate sequence', async () => {
      const sql = `insert into events (experiment_id, interaction_id, event_type, sequence, occurred_at) values ($1, $2, 'phase', 1, now())`;
      await expectError(db.query(sql, [exp.id, it1.id]), '23505');
    });

    it('decision event without seen_at', async () => {
      const sql = `insert into events (experiment_id, interaction_id, participant_id, event_type, action_index, sequence, occurred_at, decision_ms)
        values ($1, $2, $3, 'initial_choice', 0, 2, now(), 1200)`;
      await expectError(db.query(sql, [exp.id, it1.id, pA.id]), '23514');
    });

    it('timeout without is_timeout', async () => {
      const sql = `insert into events (experiment_id, interaction_id, participant_id, event_type, action_index, sequence, occurred_at, seen_at, decision_ms)
        values ($1, $2, $3, 'timeout', 0, 2, now(), now(), 30000)`;
      await expectError(db.query(sql, [exp.id, it1.id, pA.id]), '23514');
    });

    it('keep flagged as timeout', async () => {
      const sql = `insert into events (experiment_id, interaction_id, participant_id, event_type, action_index, is_timeout, sequence, occurred_at, seen_at, decision_ms)
        values ($1, $2, $3, 'keep', 0, true, 2, now(), now(), 30000)`;
      await expectError(db.query(sql, [exp.id, it1.id, pA.id]), '23514');
    });

    it('change without action', async () => {
      const sql = `insert into events (experiment_id, interaction_id, participant_id, event_type, sequence, occurred_at, seen_at, decision_ms)
        values ($1, $2, $3, 'change', 2, now(), now(), 5)`;
      await expectError(db.query(sql, [exp.id, it1.id, pA.id]), '23514');
    });

    it('unknown event type', async () => {
      const sql = `insert into events (experiment_id, interaction_id, event_type, sequence, occurred_at) values ($1, $2, 'match', 2, now())`;
      await expectError(db.query(sql, [exp.id, it1.id]), '23514');
    });

    it('event of another experiment', async () => {
      const sql = `insert into events (experiment_id, interaction_id, event_type, sequence, occurred_at) values ($1, $2, 'phase', 2, now())`;
      await expectError(db.query(sql, [exp2.id, it1.id]), '23503');
    });

    it('initial choice', async () => {
      const sql = `insert into events (experiment_id, interaction_id, participant_id, event_type, action_index, sequence, occurred_at, seen_at, decision_ms)
        values ($1, $2, $3, 'initial_choice', 0, 2, now(), now() - interval '1.2 s', 1200)`;
      await expectOk(db.query(sql, [exp.id, it1.id, pA.id]));
    });

    it('timeout_second_chance', async () => {
      const sql = `insert into events (experiment_id, interaction_id, participant_id, event_type, is_timeout, sequence, occurred_at, seen_at, decision_ms, metadata)
        values ($1, $2, $3, 'timeout_second_chance', true, 3, now(), now() - interval '30 s', 30000, '{"chance": 2}')`;
      await expectOk(db.query(sql, [exp.id, it1.id, pB.id]));
    });

    it('disconnect', async () => {
      const sql = `insert into events (experiment_id, interaction_id, participant_id, event_type, sequence, occurred_at, metadata)
        values ($1, $2, $3, 'disconnect', 4, now(), '{"reason": "no_heartbeat"}')`;
      await expectOk(db.query(sql, [exp.id, it1.id, pB.id]));
    });

    it('edit an event', async () => {
      const sql = `update events set sequence = 9 where interaction_id = $1 and sequence = 1`;
      await expectError(db.query(sql, [it1.id]), '23001');
    });

    it('events of completed interaction', async () => {
      const sql = `insert into events (experiment_id, interaction_id, participant_id, event_type, action_index, sequence, occurred_at, seen_at, decision_ms)
        values ($1, $2, $3, 'initial_choice', 0, 1, now(), now(), 800), ($1, $2, $4, 'initial_choice', 1, 2, now(), now(), 900)`;
      await expectOk(db.query(sql, [exp.id, it3.id, pA.id, pC.id]));
    });

    it('end event', async () => {
      const sql = `insert into events (experiment_id, interaction_id, event_type, sequence, occurred_at) values ($1, $2, 'end', 3, now())`;
      await expectOk(db.query(sql, [exp.id, it3.id]));
    });
  });

  describe('8. updated_at trigger', () => {
    it('updated_at trigger', async () => {
      const before = await one<{ updated_at: Date }>(db, `select updated_at from participants where id = $1`, [pB.id]);
      await sleep(20);
      await db.query(`update participants set last_seen_at = now() where id = $1`, [pB.id]);
      const after = await one<{ updated_at: Date }>(db, `select updated_at from participants where id = $1`, [pB.id]);
      expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    });
  });

  describe('9. The export columns can all be produced from the schema', () => {
    const EXPECT = {
      participants:
        'participant_id, experiment_id, experiment_title, identifier, window_index, quiz_attempts, quiz_passed, status, completed_interactions, payment_interaction_id, payment_amount, excluded_reason, reason, last_seen_at, created_date',
      interactions:
        'interaction_id, experiment_id, interaction_number, is_test, status, mode, window_index, participant1_id, participant1_identifier, participant2_id, participant2_identifier, pair_id, first_mover, initial_action1_index, initial_action1, initial_action2_index, initial_action2, final_action1_index, final_action1, final_action2_index, final_action2, final_payoff1, final_payoff2, change_count, started_at, ended_at, end_reason, participant1_interaction_number, participant1_is_test, participant2_interaction_number, participant2_is_test',
      events:
        'event_id, interaction_id, interaction_number, experiment_id, participant_id, participant_identifier, event_type, action_index, action_label, is_timeout, seen_at, decision_ms, sequence, timestamp, participant_interaction_number, participant_is_test',
    };
    const SQL = {
      participants: `select p.id as participant_id, p.experiment_id, e.title as experiment_title, p.identifier,
          w.window_index, coalesce(a.attempts, 0) as quiz_attempts, coalesce(a.passed, false) as quiz_passed,
          p.status, p.completed_interactions, p.payment_interaction_id, p.payment_amount,
          p.excluded_reason, coalesce(p.excluded_reason, p.drop_reason) as reason,
          p.last_seen_at, p.created_at as created_date
        from participants p
        join experiments e on e.id = p.experiment_id
        join participation_windows w on w.id = p.window_id
        left join lateral (select count(*)::int as attempts, bool_or(passed) as passed
                           from comprehension_attempts ca where ca.participant_id = p.id) a on true
        where p.experiment_id = $1 order by p.created_at, p.id`,
      interactions: `select i.id as interaction_id, i.experiment_id, i.interaction_number, i.is_test, i.status, i.mode,
          w1.window_index, i.participant1_id, p1.identifier as participant1_identifier,
          i.participant2_id, p2.identifier as participant2_identifier, i.pair_id, i.first_mover,
          i.initial_action1_index, g.actions1[i.initial_action1_index + 1] as initial_action1,
          i.initial_action2_index, g.actions2[i.initial_action2_index + 1] as initial_action2,
          i.final_action1_index, g.actions1[i.final_action1_index + 1] as final_action1,
          i.final_action2_index, g.actions2[i.final_action2_index + 1] as final_action2,
          i.final_payoff1, i.final_payoff2, i.change_count, i.started_at, i.ended_at, i.end_reason,
          i.participant1_interaction_number, i.participant1_is_test,
          i.participant2_interaction_number, i.participant2_is_test
        from interactions i
        join experiments e on e.id = i.experiment_id
        join games g on g.id = e.game_id
        join participants p1 on p1.id = i.participant1_id
        join participants p2 on p2.id = i.participant2_id
        join participation_windows w1 on w1.id = p1.window_id
        where i.experiment_id = $1 order by i.started_at, i.id`,
      events: `select ev.id as event_id, ev.interaction_id, i.interaction_number, ev.experiment_id,
          ev.participant_id, p.identifier as participant_identifier, ev.event_type, ev.action_index,
          case when ev.participant_id = i.participant1_id then g.actions1[ev.action_index + 1]
               when ev.participant_id = i.participant2_id then g.actions2[ev.action_index + 1] end as action_label,
          ev.is_timeout, ev.seen_at, ev.decision_ms, ev.sequence, ev.occurred_at as "timestamp",
          case when ev.participant_id = i.participant1_id then i.participant1_interaction_number
               when ev.participant_id = i.participant2_id then i.participant2_interaction_number
               end as participant_interaction_number,
          case when ev.participant_id = i.participant1_id then i.participant1_is_test
               when ev.participant_id = i.participant2_id then i.participant2_is_test end as participant_is_test
        from events ev
        join interactions i on i.id = ev.interaction_id
        join experiments e on e.id = ev.experiment_id
        join games g on g.id = e.game_id
        left join participants p on p.id = ev.participant_id
        where ev.experiment_id = $1 order by i.started_at, ev.interaction_id, ev.sequence`,
    };

    // The Db interface returns rows only, so these read the column names from the driver itself.
    const columns = (result: { fields: Array<{ name: string }> }): string =>
      result.fields.map((field) => field.name).join(', ');
    let interactionRows: InteractionExportRow[] = [];
    let eventRows: EventExportRow[] = [];

    it('participants.csv columns (15), 3 rows', async () => {
      const r = await t.raw(SQL.participants, [exp.id]);
      expect(columns(r)).toBe(EXPECT.participants);
      expect(r.fields).toHaveLength(15);
      expect(r.rows).toHaveLength(3);
    });

    it('interactions.csv columns (31), 3 rows', async () => {
      const r = await t.raw<InteractionExportRow>(SQL.interactions, [exp.id]);
      interactionRows = r.rows;
      expect(columns(r)).toBe(EXPECT.interactions);
      expect(r.fields).toHaveLength(31);
      expect(r.rows).toHaveLength(3);
    });

    it('interactions labels', () => {
      const done = interactionRows.find((x) => x.status === 'completed');
      expect(done).toMatchObject({ initial_action1: 'שיתוף פעולה', final_action2: 'בגידה', window_index: 0 });
    });

    it('events.csv columns (16), 7 rows', async () => {
      const r = await t.raw<EventExportRow>(SQL.events, [exp.id]);
      eventRows = r.rows;
      expect(columns(r)).toBe(EXPECT.events);
      expect(r.fields).toHaveLength(16);
      expect(r.rows).toHaveLength(7);
    });

    it('events action_label', () => {
      const labels = eventRows.filter((x) => x.event_type === 'initial_choice').map((x) => x.action_label);
      // PGlite's clock ticks in whole milliseconds, so two interactions can share a started_at and
      // then come in either order: compare the labels without their order.
      expect(labels.toSorted()).toEqual(['שיתוף פעולה', 'שיתוף פעולה', 'בגידה'].toSorted());
    });

    it("events participant_interaction_number and participant_is_test: the event participant's own (Q4)", () => {
      for (const row of eventRows) {
        expect(row.participant_interaction_number === null, row.event_type).toBe(row.participant_id === null);
        expect(row.participant_is_test === null, row.event_type).toBe(row.participant_id === null);
      }
      // it1 pairs pA's first interaction with pB's third, which is pB's test interaction:
      // interaction_number shows the lower number, the new columns each participant's own.
      const own = (participantId: string): Array<[number, number | null, boolean | null]> =>
        eventRows
          .filter((x) => x.interaction_id === it1.id && x.participant_id === participantId)
          .map((x) => [x.interaction_number, x.participant_interaction_number, x.participant_is_test]);
      expect(own(pA.id)).toEqual([[1, 1, false]]);
      expect(own(pB.id)).toEqual([
        [1, 3, true],
        [1, 3, true],
      ]);
    });
  });
});

describe('schema fixes', () => {
  let t: SchemaTestDb;
  let db: ClosableDb;

  // Rows that later checks reuse, in the order they are created.
  let game: IdRow;
  let exp: IdRow & { updated_at: Date };
  let win: IdRow;
  let p1: IdRow;
  let p2: IdRow;
  let p3: IdRow;
  let interaction: IdRow;

  beforeAll(async () => {
    t = await createSchemaTestDb();
    db = t.db;
    // Fixtures: a submitted game.
    game = await one<IdRow>(
      db,
      `insert into games (title, actions1, actions2, payoffs)
        values ('PD', array['a','b'], array['a','b'], '[{"a1":0,"a2":0,"p1":3,"p2":3},{"a1":0,"a2":1,"p1":1,"p2":4},{"a1":1,"a2":0,"p1":4,"p2":1},{"a1":1,"a2":1,"p1":2,"p2":2}]')
        returning id`,
    );
    await db.query(`update games set status = 'submitted' where id = $1`, [game.id]);
  });

  afterAll(async () => {
    await t.close();
  });

  describe('games_returned_note: blank notes are refused', () => {
    it('returned with empty note', async () => {
      const sql = `update games set status = 'returned', review_note = '' where id = $1`;
      await expectError(db.query(sql, [game.id]), '23514');
    });

    it('returned with blank note', async () => {
      const sql = `update games set status = 'returned', review_note = '   ' where id = $1`;
      await expectError(db.query(sql, [game.id]), '23514');
    });

    it('returned with null note', async () => {
      const sql = `update games set status = 'returned', review_note = null where id = $1`;
      await expectError(db.query(sql, [game.id]), '23514');
    });

    it('returned with a note', async () => {
      const sql = `update games set status = 'returned', review_note = 'fix the payoffs' where id = $1`;
      await expectOk(db.query(sql, [game.id]));
    });
  });

  describe('experiments_set_updated_at skips the sweep claim', () => {
    let claim: { swept_at: Date | null; updated_at: Date } | undefined;

    beforeAll(async () => {
      await db.query(`update games set status = 'approved', approved_at = now(), review_note = null where id = $1`, [
        game.id,
      ]);
      exp = await one<typeof exp>(
        db,
        `insert into experiments (game_id, title, learning_interactions, decision_seconds, mode, conversion, identifier_label)
          values ($1, 'Exp', 1, 30, 'reactive', 0.1, 'id') returning id, updated_at`,
        [game.id],
      );
      win = await one<IdRow>(
        db,
        `insert into participation_windows (experiment_id, window_index, join_opens_at, join_closes_at, session_ends_at)
          values ($1, 0, now(), now() + interval '15 min', now() + interval '75 min') returning id`,
        [exp.id],
      );
    });

    it('claim returns a row', async () => {
      // Time passes first, so that a claim that did touch updated_at would move it.
      await sleep(20);
      const { rows } = await db.query<{ swept_at: Date | null; updated_at: Date }>(
        `update experiments set swept_at = date_trunc('milliseconds', clock_timestamp())
          where id = $1 and (swept_at is null or swept_at <= date_trunc('milliseconds', clock_timestamp()) - interval '15 seconds')
          returning swept_at, updated_at`,
        [exp.id],
      );
      claim = rows[0];
      expect(claim?.swept_at).toBeTruthy();
    });

    it('claim leaves updated_at alone', () => {
      // The same instant, to the millisecond.
      expect(claim?.updated_at).toEqual(exp.updated_at);
    });

    it('second claim within 15 s gets no row', async () => {
      const sql = `update experiments set swept_at = date_trunc('milliseconds', clock_timestamp())
        where id = $1 and (swept_at is null or swept_at <= date_trunc('milliseconds', clock_timestamp()) - interval '15 seconds') returning swept_at`;
      const again = await db.query(sql, [exp.id]);
      expect(again.rows).toHaveLength(0);
    });

    it('an edit moves updated_at', async () => {
      await sleep(20);
      const edited = await one<{ updated_at: Date }>(
        db,
        `update experiments set title = 'Exp 2' where id = $1 returning updated_at`,
        [exp.id],
      );
      expect(edited.updated_at.getTime()).toBeGreaterThan(exp.updated_at.getTime());
    });
  });

  describe('participants_identifier_normalized', () => {
    const ins = (identifier: string): Promise<unknown> =>
      db.query(`insert into participants (experiment_id, window_id, identifier) values ($1, $2, $3)`, [
        exp.id,
        win.id,
        identifier,
      ]);

    const accept: ReadonlyArray<readonly [identifier: string, label: string]> = [
      ['12345', 'digits'],
      ['dana cohen', 'inner space'],
      ["ג'ורג' כהן", 'Hebrew with geresh and space'],
      ['a.b+c_d-e@uni.ac.il', 'e-mail'],
      ['-12', 'leading minus'],
      ["o'brien, dana", 'apostrophe and comma'],
      ['x'.repeat(64), '64 characters'],
      ['דנה', 'Hebrew'],
    ];
    for (const [identifier, label] of accept) {
      it('identifier accepted: ' + label, async () => {
        await expectOk(ins(identifier));
      });
    }

    const reject: ReadonlyArray<readonly [identifier: string, label: string]> = [
      ['', 'empty'],
      [' abc', 'leading space'],
      ['abc ', 'trailing space'],
      ['Abc', 'upper case'],
      [`a${TAB}b`, 'tab'],
      [`a${NEWLINE}b`, 'newline'],
      [`${TAB}abc`, 'leading tab'],
      ['a;=1+1', 'semicolon'],
      ['y'.repeat(65), '65 characters'],
      [`a${NO_BREAK_SPACE}b`, 'no-break space'],
      [`a${ZERO_WIDTH_SPACE}b`, 'zero-width space'],
      [`${RIGHT_TO_LEFT_MARK}12345`, 'right-to-left mark'],
      [`a${LINE_SEPARATOR}b`, 'line separator'],
      [`a${BYTE_ORDER_MARK}b`, 'byte order mark'],
      [`a${NEXT_LINE}b`, 'next line (C1)'],
      [`a${IDEOGRAPHIC_SPACE}b`, 'ideographic space'],
      [`a${SOFT_HYPHEN}b`, 'soft hyphen'],
      [`a${RIGHT_TO_LEFT_OVERRIDE}b`, 'bidi override'],
      [`abc${NO_BREAK_SPACE}`, 'trailing no-break space'],
      [`a${DEL}b`, 'DEL'],
    ];
    for (const [identifier, label] of reject) {
      it('identifier refused: ' + label, async () => {
        await expectError(ins(identifier), '23514');
      });
    }

    const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    // Inserts 'a' + the character + 'b' for each code point, each in its own subtransaction that
    // is undone, and reports which ones the constraint accepted. Other errors fail the test.
    const verdicts = async (codes: readonly number[]): Promise<{ accepted: number[]; refused: number[] }> => {
      await db.query(`create or replace function pg_temp.identifier_verdicts(p_exp uuid, p_win uuid, p_codes int[])
        returns table (code int, accepted boolean) language plpgsql as $f$
        declare
          c int;
          ok boolean;
        begin
          foreach c in array p_codes loop
            ok := null;
            begin
              insert into participants (experiment_id, window_id, identifier) values (p_exp, p_win, 'a' || chr(c) || 'b');
              ok := true;
              raise exception 'undo' using errcode = 'P0001';
            exception
              when check_violation then ok := false;
              when raise_exception then null;
            end;
            code := c;
            accepted := ok;
            return next;
          end loop;
        end $f$`);
      const { rows } = await db.query<{ code: number; accepted: boolean }>(
        'select code, accepted from pg_temp.identifier_verdicts($1, $2, $3::int[])',
        [exp.id, win.id, `{${codes.join(',')}}`],
      );
      expect(rows).toHaveLength(codes.length);
      return {
        accepted: rows.filter((row) => row.accepted).map((row) => row.code),
        refused: rows.filter((row) => !row.accepted).map((row) => row.code),
      };
    };
    const hex = (codes: number[]): string[] => codes.map((code) => code.toString(16));

    it('identifier refused: every control, invisible and non-ASCII space character', async () => {
      // Unicode Default_Ignorable_Code_Point, the C0 and C1 controls, the space separators other
      // than U+0020, the line and paragraph separators and the interlinear annotation marks.
      const forbidden = [
        ...range(0x01, 0x1f),
        ...range(0x7f, 0xa0),
        0xad,
        0x34f,
        0x61c,
        0x115f,
        0x1160,
        0x1680,
        0x17b4,
        0x17b5,
        ...range(0x180b, 0x180f),
        ...range(0x2000, 0x200f),
        ...range(0x2028, 0x202f),
        ...range(0x205f, 0x206f),
        0x3000,
        0x3164,
        ...range(0xfe00, 0xfe0f),
        0xfeff,
        0xffa0,
        ...range(0xfff0, 0xfffb),
        ...range(0x1bca0, 0x1bca3),
        ...range(0x1d173, 0x1d17a),
        ...range(0xe0000, 0xe0fff),
      ];
      expect(hex((await verdicts(forbidden)).accepted)).toEqual([]);
    });

    it('identifier accepted: lowercase ASCII, Hebrew and Arabic letters, digits and signs', async () => {
      const upper = range(0x41, 0x5a);
      const allowed = [
        ...range(0x20, 0x7e).filter((code) => code !== 0x3b && !upper.includes(code)),
        ...range(0xa1, 0xac),
        ...range(0xae, 0xbf),
        ...range(0xdf, 0xff).filter((code) => code !== 0xf7),
        0x5be,
        ...range(0x5d0, 0x5ea),
        0x5f3,
        0x5f4,
        ...range(0x621, 0x64a),
        ...range(0x660, 0x669),
        0x2010,
        0x2013,
        0x2019,
        0x20aa,
      ];
      expect(hex((await verdicts(allowed)).refused)).toEqual([]);
      expect(hex((await verdicts([0x3b, ...upper])).accepted)).toEqual([]);
    });
  });

  describe('Append-only: no UPDATE, DELETE or TRUNCATE; cascades blocked', () => {
    beforeAll(async () => {
      p1 = await one<IdRow>(db, `select id from participants where identifier = '12345'`);
      p2 = await one<IdRow>(db, `select id from participants where identifier = 'dana cohen'`);
      p3 = await one<IdRow>(db, `select id from participants where identifier = 'דנה'`);
      await db.query(
        `insert into comprehension_attempts (participant_id, attempt_number, answers, correct_count, question_count, passed)
          values ($1, 1, '[]', 0, 0, true)`,
        [p1.id],
      );
    });

    it('delete an attempt', async () => {
      await expectError(db.query(`delete from comprehension_attempts where participant_id = $1`, [p1.id]), '23001');
    });

    it('truncate attempts', async () => {
      await expectError(db.query(`truncate comprehension_attempts`), '23001');
    });

    it('delete a participant who has attempts (cascade)', async () => {
      await expectError(db.query(`delete from participants where id = $1`, [p1.id]), '23001');
    });

    it('delete a participant with no attempts', async () => {
      await expectOk(db.query(`delete from participants where id = $1`, [p3.id]));
    });

    it('update an event', async () => {
      interaction = await one<IdRow>(
        db,
        `insert into interactions (experiment_id, participant1_id, participant2_id, participant1_interaction_number, participant1_is_test, participant2_interaction_number, participant2_is_test, mode, decision_seconds)
          values ($1, $2, $3, 1, false, 1, false, 'reactive', 30) returning id`,
        [exp.id, p1.id, p2.id],
      );
      await db.query(
        `insert into events (experiment_id, interaction_id, event_type, sequence, occurred_at) values ($1, $2, 'start', 1, now())`,
        [exp.id, interaction.id],
      );
      await expectError(db.query(`update events set sequence = 2 where interaction_id = $1`, [interaction.id]), '23001');
    });

    it('delete an event', async () => {
      await expectError(db.query(`delete from events where interaction_id = $1`, [interaction.id]), '23001');
    });

    it('truncate events', async () => {
      await expectError(db.query(`truncate events`), '23001');
    });

    it('delete an interaction that has events (cascade)', async () => {
      await expectError(db.query(`delete from interactions where id = $1`, [interaction.id]), '23001');
    });

    it('delete an experiment that has participants', async () => {
      await expectError(db.query(`delete from experiments where id = $1`, [exp.id]), '23503');
    });
  });

  describe('interactions_completed_result works both ways', () => {
    it('in-progress row with a final payoff', async () => {
      await expectError(db.query(`update interactions set final_payoff1 = 3 where id = $1`, [interaction.id]), '23514');
    });

    it('incomplete row with final actions', async () => {
      const sql = `update interactions set status = 'incomplete', phase = 'cancelled', ended_at = now(), end_reason = 'no_heartbeat',
        final_action1_index = 0, final_action2_index = 1 where id = $1`;
      await expectError(db.query(sql, [interaction.id]), '23514');
    });

    it('completed row missing one payoff', async () => {
      const sql = `update interactions set status = 'completed', phase = 'completed', ended_at = now(),
        initial_action1_index = 0, initial_action2_index = 1, final_action1_index = 0, final_action2_index = 1, final_payoff1 = 1 where id = $1`;
      await expectError(db.query(sql, [interaction.id]), '23514');
    });

    it('incomplete row with no result', async () => {
      const sql = `update interactions set status = 'incomplete', phase = 'cancelled', ended_at = now(), end_reason = 'no_heartbeat' where id = $1`;
      await expectOk(db.query(sql, [interaction.id]));
    });
  });
});

describe('admin sessions and failed logins (rule 15, Q22)', () => {
  let t: SchemaTestDb;
  let db: ClosableDb;
  const hash = 'ab'.repeat(32);

  beforeAll(async () => {
    t = await createSchemaTestDb();
    db = t.db;
  });

  afterAll(async () => {
    await t.close();
  });

  it('a session expires after it starts', async () => {
    await expectOk(db.query(`insert into admin_sessions (expires_at) values (now() + interval '12 hours')`));
    await expectError(db.query(`insert into admin_sessions (created_at, expires_at) values (now(), now())`), '23514');
    await expectError(
      db.query(`insert into admin_sessions (created_at, expires_at) values (now(), now() - interval '1 second')`),
      '23514',
    );
  });

  it('a session is revoked no earlier than it started', async () => {
    const session = await one<IdRow>(
      db,
      `insert into admin_sessions (expires_at) values (now() + interval '12 hours') returning id`,
    );
    await expectError(
      db.query(`update admin_sessions set revoked_at = created_at - interval '1 second' where id = $1`, [session.id]),
      '23514',
    );
    await expectOk(db.query(`update admin_sessions set revoked_at = created_at where id = $1`, [session.id]));
  });

  it('a failed login stores a kind and a 64-digit lowercase hex HMAC, never an address', async () => {
    await expectOk(db.query(`insert into admin_login_failures (kind, key_hash) values ('address', $1)`, [hash]));
    await expectOk(db.query(`insert into admin_login_failures (kind, key_hash) values ('device', $1)`, [hash]));
    await expectError(db.query(`insert into admin_login_failures (kind, key_hash) values ('ip', $1)`, [hash]), '23514');
    for (const bad of ['203.0.113.7', hash.toUpperCase(), hash.slice(1), `${hash}0`]) {
      await expectError(db.query(`insert into admin_login_failures (kind, key_hash) values ('address', $1)`, [bad]), '23514');
    }
  });
});
