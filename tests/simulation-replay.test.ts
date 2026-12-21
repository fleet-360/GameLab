// The simulation's replay check (tests/simulation/replay.ts) on a real game played through the
// pipeline on PGlite: it explains an untouched store, and it reports every kind of tampering, so a
// clean simulation run means something.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgliteDb } from '../server/db/pglite.js';
import { EVENT_COLUMNS, INTERACTION_COLUMNS } from '../server/interactions.js';
import type { EventRow, GameRules, InteractionState, Mode } from '../src/engine/index.js';
import type { ActionBody, GameReply } from '../src/lib/api-types.js';
import { createTestDb, type TestDb } from './helpers/db.js';
import { createExperimentFixture, FIXTURE_ANSWERS, ParticipantClient, randomParticipantEnv } from './helpers/participant.js';
import { type ReplayCall, type ReplayInput, replayInteraction } from './simulation/replay.js';

let t: TestDb;
const env = randomParticipantEnv();
let played: ReplayInput;

/** A player whose state and action replies are kept, as a simulation bot keeps them. */
class Recorded extends ParticipantClient {
  constructor(private readonly calls: ReplayCall[]) {
    super(() => pgliteDb(t.pg), env, () => 0.25);
  }

  private keep(kind: 'state' | 'action', body: ActionBody | null, reply: GameReply | undefined): GameReply {
    if (!reply?.view) throw new Error(`no view in the ${kind} reply`);
    this.calls.push({ role: reply.view.role, kind, body, view: reply.view });
    return reply;
  }

  async play(): Promise<GameReply> {
    const reply = await this.state();
    return this.keep('state', null, reply.status === 200 ? reply.body : undefined);
  }

  async act(body: ActionBody): Promise<GameReply> {
    const reply = await this.action(body);
    return this.keep('action', body, reply.status === 200 ? reply.body : reply.body.state);
  }
}

beforeAll(async () => {
  t = await createTestDb();
  const x = await createExperimentFixture(t.db, { mode: 'reactive', learning: 1 });
  const calls: ReplayCall[] = [];
  const a = new Recorded(calls);
  const b = new Recorded(calls);
  for (const [p, name] of [[a, 'replay-a'], [b, 'replay-b']] as const) {
    expect((await p.join(x.id, name)).status).toBe(201);
    expect((await p.quiz([...FIXTURE_ANSWERS])).body.passed).toBe(true);
  }
  expect((await a.lobby()).body.status).toBe('playing');
  const va = (await a.play()).view;
  await b.play();
  const id = va.interactionId;
  const [one, two] = va.role === 1 ? [a, b] : [b, a];
  // A stale click, both initial choices (a draw of 0.25 makes role 1 the first mover), a change, a keep.
  await one.act({ interactionId: id, kind: 'initial', actionIndex: 0, chance: 2 });
  await one.act({ interactionId: id, kind: 'initial', actionIndex: 0, chance: 1 });
  await two.play();
  const revealed = await two.act({ interactionId: id, kind: 'initial', actionIndex: 1, chance: 1 });
  expect(revealed.view.revealed).toBe(true);
  const turn = await one.play();
  const changed = await one.act({ interactionId: id, kind: 'change', actionIndex: 1, version: turn.view.version });
  await one.act({ interactionId: id, kind: 'keep', version: turn.view.version });
  const mine = await two.play();
  const done = await two.act({ interactionId: id, kind: 'keep', version: mine.view.version });
  expect([changed.view.changeCount, done.view.status]).toEqual([1, 'completed']);
  await one.play();

  const [row] = (await t.db.query<InteractionState>(`SELECT ${INTERACTION_COLUMNS.join(', ')} FROM interactions WHERE id = $1`, [id])).rows;
  const events = (await t.db.query<EventRow>(`SELECT ${EVENT_COLUMNS.join(', ')} FROM events WHERE interaction_id = $1 ORDER BY sequence`, [id])).rows;
  const [experiment] = (
    await t.db.query<ReplayInput['experiment'] & { mode: Mode }>(
      'SELECT id, mode, decision_seconds, learning_interactions FROM experiments WHERE id = $1',
      [x.id],
    )
  ).rows;
  const [game] = (await t.db.query<GameRules>('SELECT actions1, actions2, payoffs FROM games WHERE id = $1', [x.gameId])).rows;
  if (!row || !experiment || !game) throw new Error('the game was not stored');
  played = { row, events, game, experiment, calls };
});

afterAll(async () => {
  await t.close();
});

/** The played input with one part changed; everything else shared. */
function tampered(change: (copy: ReplayInput) => void): ReplayInput {
  const copy: ReplayInput = {
    ...played,
    row: { ...played.row },
    events: played.events.map((event) => ({ ...event, metadata: { ...event.metadata } })),
    calls: played.calls.map((call) => ({ ...call, view: { ...call.view } })),
  };
  change(copy);
  return copy;
}

describe('replayInteraction', () => {
  it('explains a game exactly as the server stored it', () => {
    expect(played.events.map((e) => e.event_type)).toEqual(['start', 'initial_choice', 'initial_choice', 'phase', 'change', 'phase', 'keep', 'end']);
    expect(replayInteraction(played).problems).toEqual([]);
  });

  it('reports an event field the engine would not have written', () => {
    const problems = replayInteraction(tampered((c) => {
      const event = c.events.find((e) => e.event_type === 'change');
      if (event) event.decision_ms = (event.decision_ms ?? 0) + 1;
    })).problems;
    expect(problems.join('\n')).toMatch(/#5 change .*decision_ms/);
  });

  it('reports a missing event and an event no input explains', () => {
    expect(replayInteraction(tampered((c) => void c.events.pop())).problems.join('\n')).toMatch(/the engine made #8 end, which was not stored/);
    const extra = tampered((c) => {
      const last = c.events.at(-1) as EventRow;
      c.events.push({ ...last, sequence: last.sequence + 1, event_type: 'keep' });
    });
    expect(replayInteraction(extra).problems.join('\n')).toMatch(/stored event #9 keep .*has no engine counterpart/);
  });

  it('reports a stored row that is not the engine’s', () => {
    const problems = replayInteraction(tampered((c) => {
      c.row.final_payoff1 = '99';
      c.row.version += 1;
    })).problems;
    expect(problems).toEqual([expect.stringMatching(/^column final_payoff1:/), expect.stringMatching(/^column version:/)]);
  });

  it('reports a call it was not told about, and a reply that is not the engine’s view', () => {
    // Without the second player's first state call, their decision was never seen (rule 3).
    const unseen = tampered((c) => {
      const index = c.calls.findIndex((call) => call.kind === 'state' && call.role !== c.calls[0]?.role);
      c.calls.splice(index, 1);
    });
    expect(replayInteraction(unseen).problems.length).toBeGreaterThan(0);
    const shown = tampered((c) => {
      const call = c.calls.find((x) => x.kind === 'action');
      if (call) call.view = { ...call.view, changeCount: call.view.changeCount + 1 };
    });
    expect(replayInteraction(shown).problems.join('\n')).toMatch(/differs from the engine's view in changeCount/);
  });

  it('reports a first-mover draw that was not the recorded one', () => {
    const problems = replayInteraction(tampered((c) => {
      const phase = c.events.find((e) => e.event_type === 'phase');
      if (phase) phase.metadata = { ...phase.metadata, draw: 0.75 };
    })).problems;
    expect(problems.join('\n')).toMatch(/#4 phase .*metadata/);
  });
});
