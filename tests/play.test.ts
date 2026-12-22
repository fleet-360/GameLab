// Live play through the real pipeline on PGlite: the state and action routes
// (server/handlers/participant-play.ts) and changeInteraction (server/interactions.ts), what an
// ended interaction does to both players, the payment, and the interaction step of the sweep with
// its cron route. Time limits are reached by moving an interaction's clock back (rewind), as the
// stage 3 tests move heartbeats back.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgliteDb } from '../server/db/pglite.js';
import { handleApiRequest } from '../server/http.js';
import { cryptoRng } from '../server/random.js';
import { sweepExperiment } from '../server/sweep.js';
import type { GameReply, PlayerView } from '../src/lib/api-types.js';
import { createTestDb, type TestDb } from './helpers/db.js';
import {
  createExperimentFixture,
  FIXTURE_ANSWERS,
  ParticipantClient,
  randomParticipantEnv,
  rewindInteraction,
  type ExperimentFixture,
  type FixtureOptions,
  type ParticipantReply,
} from './helpers/participant.js';

let t: TestDb;
const env = randomParticipantEnv();
const open = () => pgliteDb(t.pg);

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});


/** A client whose random source can be swapped between calls (the first-mover and payment draws). */
class Player extends ParticipantClient {
  draws: number[] = [];
  constructor() {
    super(open, env, () => this.draws.shift() ?? 0.5);
  }
}

const fixture = (options?: FixtureOptions) => createExperimentFixture(t.db, options);

async function rows<R>(sql: string, params: Array<string | number | null> = []): Promise<R[]> {
  return (await t.db.query<R>(sql, params)).rows;
}

async function waiting(x: ExperimentFixture, identifier: string): Promise<Player> {
  const p = new Player();
  expect((await p.join(x.id, identifier)).status).toBe(201);
  expect((await p.quiz([...FIXTURE_ANSWERS])).body.passed).toBe(true);
  return p;
}

interface Pair {
  /** The client of each role. */
  role: Record<1 | 2, Player>;
  /** The identifier of each role. */
  name: Record<1 | 2, string>;
  interactionId: string;
  /** Each role's view from its first state call, which showed the initial decision. */
  first: Record<1 | 2, PlayerView>;
}

/** Two players matched; each has made one state call (rule 3: their decision is now seen). */
async function pair(x: ExperimentFixture, names: [string, string]): Promise<Pair> {
  const a = await waiting(x, names[0]);
  const b = await waiting(x, names[1]);
  expect((await a.lobby()).body.status).toBe('playing');
  const va = view(await a.state());
  const vb = view(await b.state());
  expect(vb.interactionId).toBe(va.interactionId);
  return va.role === 1
    ? { role: { 1: a, 2: b }, name: { 1: names[0], 2: names[1] }, interactionId: va.interactionId, first: { 1: va, 2: vb } }
    : { role: { 1: b, 2: a }, name: { 1: names[1], 2: names[0] }, interactionId: va.interactionId, first: { 1: vb, 2: va } };
}

function view(reply: ParticipantReply): PlayerView {
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body.view;
}

function refused(reply: ParticipantReply, status: number, code: string): GameReply {
  expect([reply.status, reply.body.code], JSON.stringify(reply.body)).toEqual([status, code]);
  expect(reply.body.error).toEqual(expect.any(String));
  return reply.body.state;
}

const initial = (p: Pair, role: 1 | 2, actionIndex: number, chance: 1 | 2 = 1) =>
  p.role[role].action({ interactionId: p.interactionId, kind: 'initial', actionIndex, chance });
const keep = (p: Pair, role: 1 | 2, version: number) => p.role[role].action({ interactionId: p.interactionId, kind: 'keep', version });
const change = (p: Pair, role: 1 | 2, actionIndex: number, version: number) =>
  p.role[role].action({ interactionId: p.interactionId, kind: 'change', actionIndex, version });

interface EventRecord {
  event_type: string;
  participant_id: string | null;
  action_index: number | null;
  is_timeout: boolean;
  seen_at: Date | null;
  decision_ms: number | null;
  sequence: number;
  occurred_at: Date;
  metadata: Record<string, unknown>;
}

const eventsOf = (interactionId: string) =>
  rows<EventRecord>('SELECT * FROM events WHERE interaction_id = $1 ORDER BY sequence', [interactionId]);
const typesOf = async (interactionId: string) => (await eventsOf(interactionId)).map((e) => e.event_type);

interface InteractionRecord {
  status: string;
  phase: string;
  end_reason: string | null;
  first_mover: number | null;
  final_action1_index: number | null;
  final_action2_index: number | null;
  final_payoff1: string | null;
  final_payoff2: string | null;
  change_count: number;
  version: number;
  event_seq: number;
  ended_at: Date | null;
  p1_seen_at: Date | null;
  p1_last_seen_at: Date | null;
  p2_last_seen_at: Date | null;
}

async function interactionRow(id: string): Promise<InteractionRecord> {
  const [row] = await rows<InteractionRecord>('SELECT * FROM interactions WHERE id = $1', [id]);
  if (!row) throw new Error(`no interaction ${id}`);
  return row;
}

interface ParticipantRecord {
  id: string;
  status: string;
  completed_interactions: number;
  last_seen_at: Date | null;
  drop_reason: string | null;
  excluded_reason: string | null;
  payment_interaction_id: string | null;
  payment_amount: string | null;
}

async function participant(x: ExperimentFixture, identifier: string): Promise<ParticipantRecord> {
  const [row] = await rows<ParticipantRecord>('SELECT * FROM participants WHERE experiment_id = $1 AND identifier = $2', [
    x.id,
    identifier,
  ]);
  if (!row) throw new Error(`no participant ${identifier}`);
  return row;
}

const rewind = (interactionId: string, seconds: number) => rewindInteraction(t.db, interactionId, seconds);

describe('the state call (POST /api/participant/state)', () => {
  it('is the heartbeat, and its reply shows the initial decision with a deadline from now (rule 3)', async () => {
    const x = await fixture();
    const p = await pair(x, ['s-1', 's-2']);
    for (const role of [1, 2] as const) {
      const v = p.first[role];
      expect(v).toMatchObject({ role, mode: 'reactive', status: 'in_progress', phase: 'initial', revealed: false, otherAction: null });
      expect(v.myDecision).toEqual({ phase: 'initial', secondChance: false, deadline: expect.any(String) as string });
      expect(Date.parse(v.myDecision?.deadline ?? '') - Date.parse(v.serverNow)).toBe(30_000);
      expect(v.countdown).toEqual({ whose: 'me', deadline: v.myDecision?.deadline });
      expect(v).toMatchObject({ interactionNumber: 1, isTest: false, actions: { mine: role === 1 ? ['A', 'B'] : ['C', 'D'] } });
    }
    const row = await interactionRow(p.interactionId);
    expect(row.version).toBe(2);
    expect(row.p1_last_seen_at).toBeInstanceOf(Date);
    expect(row.p2_last_seen_at).toBeInstanceOf(Date);
    // A second call stamps nothing new: the deadline stays, the version too.
    const again = view(await p.role[1].state());
    expect(again.myDecision?.deadline).toBe(p.first[1].myDecision?.deadline);
    expect(again.version).toBe(2);
  });

  it('reports the caller own progress with the view, and the reply holds no participant ids or answers', async () => {
    const x = await fixture();
    const p = await pair(x, ['s-3', 's-4']);
    const reply = await p.role[2].state();
    expect(reply.body).toMatchObject({ status: 'playing', reason: null, completedInteractions: 0, totalInteractions: 3 });
    expect(reply.body.serverNow).toBe(reply.body.view.serverNow);
    const ids = await rows<{ id: string }>('SELECT id FROM participants WHERE experiment_id = $1', [x.id]);
    for (const { id } of ids) expect(reply.text).not.toContain(id);
    expect(reply.text).not.toMatch(/correct_index|First\?/);
  });

  it('before any match answers 409 no_interaction', async () => {
    const x = await fixture();
    const p = await waiting(x, 's-alone');
    expect((await p.state()).body.code).toBe('no_interaction');
    expect((await p.action({ interactionId: x.id, kind: 'keep', version: 0 })).body.code).toBe('no_interaction');
  });
});

describe('a reactive interaction (rule 1)', () => {
  it('hides the first choice, reveals both at the second, and records the first-mover draw', async () => {
    const x = await fixture();
    const p = await pair(x, ['r-1', 'r-2']);
    const chosen = view(await initial(p, 1, 1));
    expect(chosen).toMatchObject({ myAction: 1, revealed: false, otherAction: null, points: null, myDecision: null });
    // While waiting, the countdown is the other player's deadline (Q16).
    expect(chosen.countdown).toEqual({ whose: 'other', deadline: p.first[2].myDecision?.deadline });
    expect(view(await p.role[2].state())).toMatchObject({ myAction: null, otherAction: null, revealed: false });

    p.role[2].draws = [0.75]; // the second choice draws the first mover: 0.75 is role 2
    const revealed = view(await initial(p, 2, 0));
    expect(revealed).toMatchObject({
      phase: 'turn',
      revealed: true,
      myAction: 0,
      otherAction: 1,
      points: { mine: 0, other: 5 },
      firstMover: 'me',
      turn: 'me',
    });
    expect(revealed.myDecision).toMatchObject({ phase: 'turn', secondChance: false });
    expect(revealed.myDecision?.deadline).not.toBeNull();

    const events = await eventsOf(p.interactionId);
    expect(events.map((e) => e.event_type)).toEqual(['start', 'initial_choice', 'initial_choice', 'phase']);
    expect(events[3]?.metadata).toEqual({ phase: 'turn', first_mover: 2, current_turn: 2, draw: 0.75 });
    expect(events.map((e) => e.sequence)).toEqual([1, 2, 3, 4]);
    expect((await interactionRow(p.interactionId)).event_seq).toBe(4);
  });

  it('plays keep, change, keep to the end, and both players count it and go back to the pool', async () => {
    const x = await fixture();
    const p = await pair(x, ['r-3', 'r-4']);
    await initial(p, 1, 0);
    p.role[2].draws = [0.25]; // role 1 moves first
    const reveal = view(await initial(p, 2, 0));
    expect(reveal.turn).toBe('other');

    const v1 = view(await p.role[1].state());
    expect(v1.turn).toBe('me');
    const kept = view(await keep(p, 1, v1.version));
    expect(kept).toMatchObject({ turn: 'other', changeCount: 0, myDecision: null });

    const v2 = view(await p.role[2].state());
    const changed = view(await change(p, 2, 1, v2.version));
    expect(changed).toMatchObject({ myAction: 1, otherAction: 0, points: { mine: 5, other: 0 }, turn: 'other', changeCount: 1 });

    const v3 = view(await p.role[1].state());
    const done = view(await keep(p, 1, v3.version));
    expect(done).toMatchObject({ status: 'completed', phase: 'completed', myAction: 0, otherAction: 1, points: { mine: 0, other: 5 } });
    expect(done.countdown).toBeNull();

    expect(await typesOf(p.interactionId)).toEqual([
      'start', 'initial_choice', 'initial_choice', 'phase', 'keep', 'phase', 'change', 'phase', 'keep', 'end',
    ]);
    const row = await interactionRow(p.interactionId);
    expect(row).toMatchObject({ status: 'completed', final_action1_index: 0, final_action2_index: 1, final_payoff1: '0', final_payoff2: '5', change_count: 1 });
    for (const name of ['r-3', 'r-4']) {
      // Back to the pool, counted, and not live until their next lobby call (Q21).
      expect(await participant(x, name)).toMatchObject({ status: 'waiting', completed_interactions: 1, last_seen_at: null });
    }
    // The other player sees the same result at their next call, which writes nothing (Q21).
    const late = await p.role[2].state();
    expect(late.body).toMatchObject({ status: 'waiting', completedInteractions: 1, view: { status: 'completed', points: { mine: 5, other: 0 } } });
    expect((await participant(x, 'r-4')).last_seen_at).toBeNull();
  });

  it('ends when both keep before any change', async () => {
    const x = await fixture();
    const p = await pair(x, ['r-5', 'r-6']);
    await initial(p, 1, 1);
    p.role[2].draws = [0.25];
    await initial(p, 2, 1);
    await keep(p, 1, view(await p.role[1].state()).version);
    const end = view(await keep(p, 2, view(await p.role[2].state()).version));
    expect(end).toMatchObject({ status: 'completed', points: { mine: 1, other: 1 } });
    expect(await typesOf(p.interactionId)).toEqual(['start', 'initial_choice', 'initial_choice', 'phase', 'keep', 'phase', 'keep', 'end']);
  });

  it('stores seen_at and decision_ms on every decision event (rule 3)', async () => {
    const x = await fixture();
    const p = await pair(x, ['r-7', 'r-8']);
    await initial(p, 1, 0);
    await initial(p, 2, 0);
    for (const event of (await eventsOf(p.interactionId)).filter((e) => e.event_type === 'initial_choice')) {
      expect(event.seen_at).toBeInstanceOf(Date);
      expect(event.decision_ms).toBe(event.occurred_at.getTime() - (event.seen_at?.getTime() ?? 0));
    }
  });
});

describe('a one-shot interaction (rule 2)', () => {
  it('is a simultaneous choice, a reveal and the end: no turns and no first mover', async () => {
    const x = await fixture({ mode: 'single' });
    const p = await pair(x, ['o-1', 'o-2']);
    await initial(p, 2, 1);
    const end = view(await initial(p, 1, 0));
    expect(end).toMatchObject({ mode: 'single', status: 'completed', revealed: true, myAction: 0, otherAction: 1, points: { mine: 0, other: 5 }, firstMover: null, turn: null });
    expect(await typesOf(p.interactionId)).toEqual(['start', 'initial_choice', 'initial_choice', 'end']);
    expect((await interactionRow(p.interactionId)).first_mover).toBeNull();
  });
});

describe('the payment (rule 11)', () => {
  it('is drawn once, when the test interaction completes, and the final reply shows the paid interaction', async () => {
    const x = await fixture({ mode: 'single', learning: 1 });
    const first = await pair(x, ['pay-1', 'pay-2']);
    await initial(first, 1, 0);
    await initial(first, 2, 0); // 3 points each
    // Both back to the pool: each lobby call makes them live again, and the second matches.
    expect((await first.role[1].lobby()).body.status).toBe('waiting');
    expect((await first.role[2].lobby()).body.status).toBe('playing');
    const v1 = view(await first.role[1].state());
    const v2 = view(await first.role[2].state());
    expect([v1.interactionNumber, v1.isTest, v2.isTest]).toEqual([2, true, true]);
    // v1 is the view of first.role[1]'s client in the new interaction, whatever its new role.
    const second: Pair =
      v1.role === 1
        ? { role: first.role, name: first.name, interactionId: v1.interactionId, first: { 1: v1, 2: v2 } }
        : {
            role: { 1: first.role[2], 2: first.role[1] },
            name: { 1: first.name[2], 2: first.name[1] },
            interactionId: v1.interactionId,
            first: { 1: v2, 2: v1 },
          };
    await initial(second, 1, 1);
    // Role 1 draws 0.9 then 0.0: the learning interaction. Role 2 draws 0.1: the test interaction.
    second.role[2].draws = [0.9, 0.0, 0.1];
    const end = await initial(second, 2, 0); // 5 points for role 1, 0 for role 2
    expect(end.body).toMatchObject({ status: 'done', completedInteractions: 2, totalInteractions: 2 });
    // Role 2 chose C against B: what the final screen shows, from the paid interaction.
    expect(end.body.payment).toEqual({
      amount: '0.00', interactionNumber: 2, isTest: true, myAction: 'C', otherAction: 'B', points: '0', conversion: '0.5',
    });

    // Role 1 of the test interaction is paid for the learning one: 3 points x 0.5.
    expect(await participant(x, second.name[1])).toMatchObject({
      status: 'done',
      completed_interactions: 2,
      payment_interaction_id: first.interactionId,
      payment_amount: '1.50',
    });
    expect(await participant(x, second.name[2])).toMatchObject({
      status: 'done',
      completed_interactions: 2,
      payment_interaction_id: second.interactionId,
      payment_amount: '0.00',
    });
    const session = await second.role[1].session();
    expect(session.body.payment).toMatchObject({ amount: '1.50', interactionNumber: 1, isTest: false, points: '3', conversion: '0.5' });
    // Both chose their first action in the learning interaction, whichever role this participant had there.
    const paid = session.body.payment;
    expect([paid?.myAction, paid?.otherAction].sort()).toEqual(['A', 'C']);
  });
});

describe('refused actions (rule 4, "Stale-action protection")', () => {
  it('a second initial choice gets 409 and writes no event', async () => {
    const x = await fixture();
    const p = await pair(x, ['x-1', 'x-2']);
    await initial(p, 1, 0);
    const before = await typesOf(p.interactionId);
    const state = refused(await initial(p, 1, 1), 409, 'initial_already_chosen');
    expect(state.view.myAction).toBe(0);
    expect(await typesOf(p.interactionId)).toEqual(before);
  });

  it('a click on a decision no reply has shown gets 409 not_seen, and that reply shows it', async () => {
    const x = await fixture();
    const a = await waiting(x, 'x-3');
    const b = await waiting(x, 'x-4');
    await a.lobby();
    const [interaction] = await rows<{ id: string }>('SELECT id FROM interactions WHERE experiment_id = $1', [x.id]);
    const interactionId = interaction?.id ?? '';
    const state = refused(await a.action({ interactionId, kind: 'initial', actionIndex: 0, chance: 1 }), 409, 'not_seen');
    expect(state.view.myDecision?.deadline).not.toBeNull();
    expect(view(await a.action({ interactionId, kind: 'initial', actionIndex: 0, chance: 1 })).myAction).toBe(0);
    expect((await b.state()).status).toBe(200);
  });

  it('a turn action out of turn or on an old version gets 409 with the current state', async () => {
    const x = await fixture();
    const p = await pair(x, ['x-5', 'x-6']);
    await initial(p, 1, 0);
    p.role[2].draws = [0.25];
    const reveal = view(await initial(p, 2, 0));
    refused(await keep(p, 2, reveal.version), 409, 'not_your_turn');
    refused(await change(p, 2, 1, reveal.version), 409, 'not_your_turn');
    const v1 = view(await p.role[1].state());
    const stale = refused(await keep(p, 1, v1.version - 1), 409, 'stale_version');
    expect(stale.view.version).toBe(v1.version);
    expect(await typesOf(p.interactionId)).toEqual(['start', 'initial_choice', 'initial_choice', 'phase']);
  });

  it('an action the game does not have gets 400 with the state; a malformed body gets 400', async () => {
    const x = await fixture();
    const p = await pair(x, ['x-7', 'x-8']);
    refused(await initial(p, 1, 3), 400, 'invalid_action');
    for (const body of [
      { interactionId: p.interactionId, kind: 'initial', actionIndex: 0 },
      { interactionId: p.interactionId, kind: 'initial', actionIndex: 0, chance: 3 },
      { interactionId: p.interactionId, kind: 'keep' },
      { interactionId: p.interactionId, kind: 'jump', version: 1 },
      { interactionId: 'nope', kind: 'keep', version: 1 },
      { kind: 'keep', version: 1 },
      { interactionId: p.interactionId, kind: 'change', actionIndex: -1, version: 1 },
    ]) {
      const reply = await p.role[1].action(body);
      expect([reply.status, reply.body.code], JSON.stringify(body)).toEqual([400, 'bad_request']);
    }
    expect(await typesOf(p.interactionId)).toEqual(['start']);
  });

  it('an action after the end gets 409 ended and writes nothing, not even the heartbeat (Q21)', async () => {
    const x = await fixture({ mode: 'single' });
    const p = await pair(x, ['x-9', 'x-10']);
    await initial(p, 1, 0);
    await initial(p, 2, 0);
    const before = await interactionRow(p.interactionId);
    const state = refused(await initial(p, 1, 1), 409, 'ended');
    expect(state.view.status).toBe('completed');
    expect(await interactionRow(p.interactionId)).toEqual(before);
    expect((await participant(x, 'x-9')).last_seen_at).toBeNull();
  });

  it('a click made on an earlier interaction gets 409 ended and shows the current one', async () => {
    const x = await fixture({ mode: 'single' });
    const p = await pair(x, ['x-11', 'x-12']);
    await initial(p, 1, 0);
    await initial(p, 2, 0);
    await p.role[1].lobby();
    await p.role[2].lobby();
    const state = refused(await initial(p, 1, 1), 409, 'ended');
    expect(state.view.interactionId).not.toBe(p.interactionId);
    expect(state.view).toMatchObject({ status: 'in_progress', phase: 'initial', myAction: null });
    expect(state.view.myDecision?.deadline).not.toBeNull();
  });
});

describe('timeouts (rules 5 and 6)', () => {
  it('a missed turn keeps the action, is recorded as a timeout, and the flow goes on as a keep', async () => {
    const x = await fixture();
    const p = await pair(x, ['t-1', 't-2']);
    await initial(p, 1, 1);
    p.role[2].draws = [0.25];
    await initial(p, 2, 0);
    await p.role[1].state(); // role 1 sees the turn, then does nothing
    await rewind(p.interactionId, 31);
    const v2 = view(await p.role[2].state());
    expect(v2).toMatchObject({ turn: 'me', changeCount: 0, otherAction: 1 });
    const events = await eventsOf(p.interactionId);
    const timeout = events.find((e) => e.event_type === 'timeout');
    expect(timeout).toMatchObject({ action_index: 1, is_timeout: true, decision_ms: 30_000 });
    expect(events.map((e) => e.event_type).slice(-2)).toEqual(['timeout', 'phase']);
    expect(events.some((e) => e.event_type === 'keep')).toBe(false);
  });

  it('a missed initial choice gives that player alone a second chance; a second miss excludes them and returns the partner', async () => {
    const x = await fixture();
    const p = await pair(x, ['t-3', 't-4']);
    await initial(p, 2, 0);
    await rewind(p.interactionId, 31);
    const second = view(await p.role[1].state());
    expect(second.myDecision).toMatchObject({ phase: 'initial', secondChance: true });
    expect(Date.parse(second.myDecision?.deadline ?? '') - Date.parse(second.serverNow)).toBe(30_000);
    // The partner, who chose, sees the fresh deadline counting down (Q16).
    expect(view(await p.role[2].state()).countdown).toEqual({ whose: 'other', deadline: second.myDecision?.deadline });
    // A click made on the first chance does not count for the second.
    refused(await initial(p, 1, 0, 1), 409, 'stale_chance');

    await rewind(p.interactionId, 31);
    const partner = await p.role[2].state();
    expect(partner.body).toMatchObject({ status: 'waiting', view: { status: 'incomplete', endReason: 'missed_both_chances' } });
    expect(await typesOf(p.interactionId)).toEqual(['start', 'initial_choice', 'timeout_second_chance', 'timeout_excluded']);
    expect(await participant(x, p.name[1])).toMatchObject({ status: 'excluded', excluded_reason: 'missed_both_chances' });
    // The partner who chose is back in the pool, uncounted (rule 6).
    expect(await participant(x, p.name[2])).toMatchObject({ status: 'waiting', completed_interactions: 0, last_seen_at: null });
    // The excluded player learns it at their next call.
    expect((await p.role[1].state()).body).toMatchObject({ status: 'excluded', reason: 'missed_both_chances' });
    expect(await interactionRow(p.interactionId)).toMatchObject({ status: 'incomplete', phase: 'cancelled', end_reason: 'missed_both_chances' });
  });
});

describe('dropouts (rule 7)', () => {
  it('a decision never seen within 45 s drops that player as turn_not_seen; the partner goes back to the pool', async () => {
    const x = await fixture();
    const a = await waiting(x, 'd-1');
    const b = await waiting(x, 'd-2');
    await a.lobby();
    const va = view(await a.state());
    await a.action({ interactionId: va.interactionId, kind: 'initial', actionIndex: 0, chance: 1 });
    await rewind(va.interactionId, 46);
    const reply = await a.state();
    expect(reply.body).toMatchObject({ status: 'waiting', view: { status: 'incomplete', endReason: 'turn_not_seen' } });
    expect(await typesOf(va.interactionId)).toEqual(['start', 'initial_choice', 'disconnect']);
    expect(await participant(x, 'd-2')).toMatchObject({ status: 'dropped', drop_reason: 'turn_not_seen' });
    expect(await participant(x, 'd-1')).toMatchObject({ status: 'waiting', completed_interactions: 0, last_seen_at: null });
    // The dropped player cannot come back: their next call shows the end and their status.
    expect((await b.state()).body).toMatchObject({ status: 'dropped', reason: 'turn_not_seen', view: { status: 'incomplete' } });
  });

  it('a player who leaves after seeing the initial decision is dropped as no_heartbeat 40 s after their last call (Q27)', async () => {
    const x = await fixture();
    const p = await pair(x, ['d-3', 'd-4']);
    await initial(p, 1, 0);
    await rewind(p.interactionId, 41);
    const reply = await p.role[1].state();
    expect(reply.body).toMatchObject({ status: 'waiting', view: { status: 'incomplete', endReason: 'no_heartbeat' } });
    // With 30 s to decide, the deadline came first: a second chance nobody showed, then the dropout.
    const events = await eventsOf(p.interactionId);
    expect(events.map((e) => e.event_type)).toEqual(['start', 'initial_choice', 'timeout_second_chance', 'disconnect']);
    expect(events[3]?.metadata).toEqual({ phase: 'initial', reason: 'no_heartbeat' });
    expect(await participant(x, p.name[2])).toMatchObject({ status: 'dropped', drop_reason: 'no_heartbeat' });
  });

  it('a heartbeat that arrives after the limit cannot undo the dropout', async () => {
    const x = await fixture();
    const p = await pair(x, ['d-5', 'd-6']);
    await initial(p, 1, 0);
    await rewind(p.interactionId, 41);
    const late = await p.role[2].state();
    expect(late.body).toMatchObject({ status: 'dropped', reason: 'no_heartbeat' });
    const row = await interactionRow(p.interactionId);
    expect(Date.now() - (row.p2_last_seen_at?.getTime() ?? 0)).toBeGreaterThan(40_000);
  });
});

describe('the sweep, step 1 (CLAUDE.md "Sweep")', () => {
  it('ends an interaction both players left, each with their own dropout (Q20)', async () => {
    const x = await fixture();
    const p = await pair(x, ['w-1', 'w-2']);
    await rewind(p.interactionId, 41);
    await t.db.query('UPDATE experiments SET swept_at = NULL WHERE id = $1', [x.id]);
    expect(await sweepExperiment(t.db, x.id, cryptoRng)).toEqual({ claimed: true, interactions: 1, dropped: 0 });
    const events = await eventsOf(p.interactionId);
    expect(events.map((e) => e.event_type)).toEqual(['start', 'timeout_second_chance', 'timeout_second_chance', 'disconnect', 'disconnect']);
    expect(await interactionRow(p.interactionId)).toMatchObject({ status: 'incomplete', end_reason: 'no_heartbeat' });
    for (const role of [1, 2] as const) {
      expect(await participant(x, p.name[role])).toMatchObject({ status: 'dropped', drop_reason: 'no_heartbeat' });
    }
    // Within 15 s nothing runs again, and an up-to-date interaction is left alone.
    expect(await sweepExperiment(t.db, x.id, cryptoRng)).toEqual({ claimed: false, interactions: 0, dropped: 0 });
  });

  it('leaves interactions with nothing due untouched, and runs at the start of a state call', async () => {
    const x = await fixture();
    const live = await pair(x, ['w-3', 'w-4']);
    const left = await pair(x, ['w-5', 'w-6']);
    const before = await interactionRow(live.interactionId);
    await rewind(left.interactionId, 46);
    await t.db.query('UPDATE experiments SET swept_at = NULL WHERE id = $1', [x.id]);
    await live.role[1].state();
    expect((await interactionRow(left.interactionId)).status).toBe('incomplete');
    const after = await interactionRow(live.interactionId);
    expect([after.version, after.event_seq]).toEqual([before.version, before.event_seq]);
  });
});

describe('the cron route (GET /api/sweep)', () => {
  const secret = randomBytes(32).toString('base64url');
  const call = (headers: Record<string, string>, cronEnv: Record<string, string | undefined> = { CRON_SECRET: secret }) =>
    handleApiRequest(new Request('http://localhost/api/sweep', { headers }), { group: 'sweep', env: cronEnv, openDb: open });

  it('needs the secret as a bearer token', async () => {
    const wrong: Array<Record<string, string>> = [
      {},
      { authorization: `Bearer ${secret}x` },
      { authorization: secret },
      { authorization: `Basic ${secret}` },
    ];
    for (const headers of wrong) {
      const response = await call(headers);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: expect.any(String) as string, code: 'sweep_unauthorized' });
    }
  });

  it('fails closed without a valid secret', async () => {
    for (const cron of [undefined, '', 'short']) {
      const response = await call({ authorization: `Bearer ${cron ?? ''}` }, { CRON_SECRET: cron });
      expect(response.status).toBe(500);
      expect(((await response.json()) as { code: string }).code).toBe('misconfigured');
    }
  });

  it('sweeps every experiment with something to sweep, through the same claim', async () => {
    const x = await fixture();
    const p = await pair(x, ['c-1', 'c-2']);
    await rewind(p.interactionId, 46);
    await t.db.query('UPDATE experiments SET swept_at = NULL');
    const response = await call({ authorization: `Bearer ${secret}` });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { experiments: number; swept: number; interactions: number; dropped: number };
    expect(body.swept).toBe(body.experiments);
    expect(body.interactions).toBeGreaterThanOrEqual(1);
    expect((await interactionRow(p.interactionId)).status).toBe('incomplete');
    const again = (await (await call({ authorization: `Bearer ${secret}` })).json()) as { swept: number };
    expect(again.swept).toBe(0);
  });
});

describe('isolation: a participant reaches only their own interaction and progress (security pass)', () => {
  it("an action on another pair's interaction is refused with 409 ended, changes nothing there, and shows nothing of it", async () => {
    const x = await fixture();
    const a = await pair(x, ['iso-a1', 'iso-a2']);
    const b = await pair(x, ['iso-b1', 'iso-b2']);
    const before = await interactionRow(b.interactionId);
    const eventsBefore = (await eventsOf(b.interactionId)).length;
    const bodies = [
      { interactionId: b.interactionId, kind: 'initial', actionIndex: 0, chance: 1 },
      { interactionId: b.interactionId, kind: 'keep', version: before.version },
      { interactionId: b.interactionId, kind: 'change', actionIndex: 1, version: before.version },
    ] as const;
    for (const body of bodies) {
      const reply = await a.role[1].action(body);
      const state = refused(reply, 409, 'ended');
      // The refusal carries the caller's own interaction, untouched.
      expect(state.view.interactionId).toBe(a.interactionId);
      expect(state.view.myAction).toBeNull();
      for (const secret of [b.name[1], b.name[2], b.role[1].token ?? '', b.role[2].token ?? '']) expect(reply.text).not.toContain(secret);
    }
    const after = await interactionRow(b.interactionId);
    expect(after.version).toBe(before.version);
    expect((await eventsOf(b.interactionId)).length).toBe(eventsBefore);
    // The other pair plays on as if nothing had happened.
    expect(view(await initial(b, 1, 0))).toMatchObject({ myAction: 0 });
  });

  it('no participant reply, from the join to the payment, carries a correct answer or anything of the partner', async () => {
    const x = await fixture({ mode: 'single', learning: 1 });
    const one = new Player();
    const two = new Player();
    const texts: Array<[string, string]> = [];
    const keep = (name: string, reply: ParticipantReply) => {
      texts.push([name, reply.text]);
      return reply;
    };
    texts.push(['experiment', (await one.experiment(x.id)).text]);
    keep('join', await one.join(x.id, 'leak-one'));
    keep('session', await one.session());
    keep('quiz failed', await one.quiz([0, 0]));
    keep('quiz passed', await one.quiz([...FIXTURE_ANSWERS]));
    await two.join(x.id, 'leak-two');
    await two.quiz([...FIXTURE_ANSWERS]);
    keep('lobby, matched', await one.lobby());
    for (let n = 0; n < 2; n++) {
      const state = keep('state', await one.state());
      const id = state.body.view.interactionId;
      await two.state();
      keep('action', await one.action({ interactionId: id, kind: 'initial', actionIndex: 0, chance: 1 }));
      keep('state, revealed', await one.state());
      await two.action({ interactionId: id, kind: 'initial', actionIndex: 1, chance: 1 });
      keep('state, ended', await one.state());
      if (n === 0) {
        keep('lobby, next', await one.lobby());
        await two.lobby();
      }
    }
    const final = keep('session, paid', await one.session());
    expect(final.body).toMatchObject({ status: 'done' });
    expect(final.body.payment).not.toBeNull();

    const partner = (await rows<{ id: string }>('SELECT id FROM participants WHERE experiment_id = $1 AND identifier = $2', [x.id, 'leak-two']))[0]?.id ?? '';
    // The questions and their options are shown (the quiz needs them); which option is right never is.
    const forbidden = ['correct_index', 'correct', 'leak-two', partner, two.token ?? ''];
    for (const [name, text] of texts) {
      for (const word of forbidden) expect(text, `${name} carries ${word}`).not.toContain(word);
    }
  });
});
