// Reactive mode (rule 1, rule 5): the six required scenarios, table-driven, each with either player
// drawn as first mover, and the turn rules around them.
import { describe, expect, it } from 'vitest';
import { ACTION_ERROR_STATUS, otherRole } from '../../src/engine/index.js';
import type { Role } from '../../src/engine/types.js';
import { at, IDS, PD, sec, T0, values } from '../helpers/engine.js';
import { Play, reveal } from '../helpers/play.js';

type Move = 'keep' | 'change' | 'timeout';

interface Scenario {
  name: string;
  /** The turn holder's move, turn after turn, starting with the first mover. */
  moves: Move[];
  /** Event types after the reveal. */
  events: string[];
  changes: number;
  /** Who holds the turn at the end, when the interaction is still in progress. */
  holder?: 'first mover' | 'other';
}

const SCENARIOS: Scenario[] = [
  {
    name: '(a) first mover keeps, other keeps: end',
    moves: ['keep', 'keep'],
    events: ['keep', 'phase', 'keep', 'end'],
    changes: 0,
  },
  {
    name: '(b) first mover changes, other keeps: end at once',
    moves: ['change', 'keep'],
    events: ['change', 'phase', 'keep', 'end'],
    changes: 1,
  },
  {
    name: '(c) keep, change, keep: end',
    moves: ['keep', 'change', 'keep'],
    events: ['keep', 'phase', 'change', 'phase', 'keep', 'end'],
    changes: 1,
  },
  {
    name: '(d) change, change, keep: end',
    moves: ['change', 'change', 'keep'],
    events: ['change', 'phase', 'change', 'phase', 'keep', 'end'],
    changes: 2,
  },
  {
    name: '(e) first mover changes, other times out: a timeout event, no keep, end',
    moves: ['change', 'timeout'],
    events: ['change', 'phase', 'timeout', 'end'],
    changes: 1,
  },
  {
    name: '(f) first mover times out in the first round: a timeout event, the turn passes to the other player',
    moves: ['timeout'],
    events: ['timeout', 'phase'],
    changes: 0,
    holder: 'other',
  },
  {
    name: '(f) continued: the other player then keeps: end',
    moves: ['timeout', 'keep'],
    events: ['timeout', 'phase', 'keep', 'end'],
    changes: 0,
  },
  {
    name: 'both players time out in the first round: end',
    moves: ['timeout', 'timeout'],
    events: ['timeout', 'phase', 'timeout', 'end'],
    changes: 0,
  },
  {
    name: 'change, then the first mover times out after the reply: the turn passes back',
    moves: ['change', 'change', 'timeout'],
    events: ['change', 'phase', 'change', 'phase', 'timeout', 'end'],
    changes: 2,
  },
];

/** A turn timeout the moves caused; times in ms after T0. */
interface Timeout {
  role: Role;
  action: number;
  seenAt: number;
  detected: number;
}

/** Plays the moves after the reveal. Each holder first polls (their seen stamp), then moves. */
function playMoves(play: Play, first: Role, moves: Move[], start: number): Timeout[] {
  const timeouts: Timeout[] = [];
  let t = start;
  moves.forEach((move, turn) => {
    const holder = turn % 2 === 0 ? first : otherRole(first);
    expect(play.state.current_turn, `turn ${turn + 1}`).toBe(holder);
    t += sec(1);
    play.poll(holder, t);
    const seenAt = ((holder === 1 ? play.state.p1_seen_at : play.state.p2_seen_at)?.getTime() ?? Number.NaN) - T0;
    const current = (holder === 1 ? play.state.current_action1_index : play.state.current_action2_index) ?? Number.NaN;
    if (move === 'keep') {
      t += sec(3);
      expect(play.keep(holder, t).error).toBeNull();
    } else if (move === 'change') {
      t += sec(3);
      expect(play.change(holder, 1 - current, t).error).toBeNull();
    } else {
      // Nobody acts; the other player's next poll, 1 ms after the deadline, applies the timeout.
      t = seenAt + sec(30) + 1;
      play.poll(otherRole(holder), t);
      timeouts.push({ role: holder, action: current, seenAt, detected: t });
    }
  });
  return timeouts;
}

describe.each([1, 2] as const)('reactive scenarios, role %i drawn as first mover', (first) => {
  it.each(SCENARIOS)('$name', (scenario) => {
    const play = new Play({ decisionSeconds: 30 });
    const revealedAt = reveal(play, first);
    const revealCount = play.events.length;
    expect(play.types).toEqual(['start', 'initial_choice', 'initial_choice', 'phase']);
    const timeouts = playMoves(play, first, scenario.moves, revealedAt);

    const after = play.after(revealCount);
    expect(after.map((event) => event.event_type)).toEqual(scenario.events);
    expect(play.state.change_count).toBe(scenario.changes);

    // Rule 5: a timeout is recorded as a timeout with the action that stays, never as a keep.
    const timeoutEvents = after.filter((event) => event.event_type === 'timeout');
    expect(timeoutEvents).toHaveLength(timeouts.length);
    timeoutEvents.forEach((event, index) => {
      const expected = timeouts[index];
      expect(expected).toBeDefined();
      if (expected === undefined) return;
      expect(event).toMatchObject({
        participant_id: play.id(expected.role),
        action_index: expected.action,
        is_timeout: true,
        seen_at: at(expected.seenAt),
        decision_ms: sec(30),
        // It took effect at the deadline; the poll 1 ms later applied it.
        occurred_at: at(expected.seenAt + sec(30)),
        recorded_at: at(expected.detected),
      });
    });
    for (const event of play.events) expect(event.is_timeout).toBe(event.event_type === 'timeout');

    // Every phase event names the player who now holds the turn.
    for (const event of after.filter((e) => e.event_type === 'phase')) {
      expect(event.metadata).toEqual({ phase: 'turn', current_turn: expect.any(Number) as number });
    }

    if (scenario.holder !== undefined) {
      expect(play.state.status).toBe('in_progress');
      expect(play.state.current_turn).toBe(scenario.holder === 'first mover' ? first : otherRole(first));
      expect(play.outcomes).toBeNull();
      return;
    }
    const { state } = play;
    expect(state).toMatchObject({ status: 'completed', phase: 'completed', end_reason: null });
    expect(state.final_action1_index).toBe(state.current_action1_index);
    expect(state.final_action2_index).toBe(state.current_action2_index);
    const cell = PD.payoffs.find((c) => c.a1 === state.final_action1_index && c.a2 === state.final_action2_index);
    expect([state.final_payoff1, state.final_payoff2]).toEqual([String(cell?.p1), String(cell?.p2)]);
    expect(state.ended_at).toEqual(after.at(-1)?.occurred_at);
    expect(play.outcomes).toEqual({ 1: { kind: 'completed', last: false }, 2: { kind: 'completed', last: false } });
    // Nothing is left pending once it ends.
    expect([state.p1_opened_at, state.p1_seen_at, state.p1_deadline, state.p2_opened_at, state.p2_seen_at, state.p2_deadline]).toEqual(
      [null, null, null, null, null, null],
    );
  });
});

describe('the reveal and the first mover (rule 1)', () => {
  it.each([
    [0, 1],
    [0.25, 1],
    [0.4999, 1],
    [0.5, 2],
    [0.9999, 2],
  ] as const)('draw %f picks role %i, and the draw is recorded', (value, firstMover) => {
    const play = new Play();
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 1, sec(1));
    play.choose(2, 0, sec(2), values(value));
    expect(play.state).toMatchObject({ phase: 'turn', first_mover: firstMover, current_turn: firstMover, initial_action1_index: 1, initial_action2_index: 0 });
    expect(play.events.at(-1)).toMatchObject({
      event_type: 'phase',
      participant_id: null,
      occurred_at: at(sec(2)),
      metadata: { phase: 'turn', first_mover: firstMover, current_turn: firstMover, draw: value },
    });
  });

  it('the player whose choice opens the turn phase learns they move first in the reply: their clock starts then', () => {
    const play = new Play({ decisionSeconds: 30 });
    reveal(play, 2);
    expect(play.state.p2_seen_at).toEqual(at(sec(2)));
    expect(play.state.p2_deadline).toEqual(at(sec(32)));
  });

  it('a first mover who chose earlier starts their clock on their next poll, not at the reveal', () => {
    const play = new Play({ decisionSeconds: 30 });
    reveal(play, 1);
    expect(play.state.p1_opened_at).toEqual(at(sec(2)));
    expect(play.state.p1_seen_at).toBeNull();
    play.poll(1, sec(3.5));
    expect(play.state.p1_seen_at).toEqual(at(sec(3.5)));
    expect(play.state.p1_deadline).toEqual(at(sec(33.5)));
  });

  it('the turn passes with a fresh clock for the next holder, from their own seen stamp', () => {
    const play = new Play({ decisionSeconds: 30 });
    reveal(play, 2);
    play.keep(2, sec(5));
    expect(play.state).toMatchObject({ current_turn: 1, p1_opened_at: at(sec(5)), p1_seen_at: null, p2_opened_at: null });
    play.poll(1, sec(6));
    expect(play.state.p1_deadline).toEqual(at(sec(36)));
  });
});

describe('turn decisions', () => {
  it('records seen_at and decision_ms on keep and change (rule 3)', () => {
    const play = new Play({ decisionSeconds: 30 });
    reveal(play, 2); // role 2 saw the turn at 2 s
    play.change(2, 1, sec(9.5));
    play.poll(1, sec(10));
    play.keep(1, sec(14.25));
    const [change, , keep] = play.after(4);
    expect(change).toMatchObject({ event_type: 'change', action_index: 1, seen_at: at(sec(2)), decision_ms: 7500, metadata: { phase: 'turn', previous: 0 } });
    expect(keep).toMatchObject({ event_type: 'keep', action_index: 0, seen_at: at(sec(10)), decision_ms: 4250, metadata: { phase: 'turn' } });
  });

  it('a change to the action already held is a keep', () => {
    const play = new Play();
    reveal(play, 1, 1, 0);
    play.poll(1, sec(3));
    expect(play.change(1, 1, sec(4)).error).toBeNull();
    expect(play.types.at(-2)).toBe('keep');
    expect(play.state).toMatchObject({ change_count: 0, current_turn: 2 });
  });

  it('changes can alternate without limit until a player keeps in reply to a change', () => {
    const play = new Play();
    let t = reveal(play, 1);
    let holder: Role = 1;
    for (let change = 1; change <= 7; change++) {
      t += sec(1);
      play.poll(holder, t);
      const current = (holder === 1 ? play.state.current_action1_index : play.state.current_action2_index) ?? 0;
      expect(play.change(holder, 1 - current, t + 500).error).toBeNull();
      holder = otherRole(holder);
    }
    play.poll(holder, t + sec(2));
    play.keep(holder, t + sec(3));
    expect(play.state).toMatchObject({ status: 'completed', change_count: 7 });
  });

  it('refuses a move out of turn, writing nothing (409)', () => {
    const play = new Play();
    reveal(play, 1);
    play.poll(2, sec(3));
    const before = { ...play.state };
    const count = play.events.length;
    const result = play.keep(2, sec(4));
    expect(result.error).toBe('not_your_turn');
    expect(ACTION_ERROR_STATUS.not_your_turn).toBe(409);
    expect(result.events).toEqual([]);
    expect(play.events).toHaveLength(count);
    expect(result.state).toEqual({ ...before, p2_last_seen_at: at(sec(4)) });
    expect(play.change(2, 1, sec(5)).error).toBe('not_your_turn');
  });

  it('refuses a turn move during the initial choice', () => {
    const play = new Play();
    play.poll(1, 0);
    expect(play.keep(1, sec(1)).error).toBe('not_your_turn');
    expect(play.change(1, 1, sec(1)).error).toBe('not_your_turn');
    expect(play.types).toEqual(['start']);
  });

  it('refuses a click sent from an earlier turn: the version it acted on is stale', () => {
    const play = new Play();
    reveal(play, 1);
    play.poll(1, sec(3));
    const oldVersion = play.shown[1];
    play.keep(1, sec(4)); // turn to role 2
    play.poll(2, sec(5));
    play.change(2, 1, sec(6)); // turn back to role 1
    play.poll(1, sec(7));
    const count = play.events.length;
    const result = play.act({ type: 'keep', role: 1, version: oldVersion }, sec(8));
    expect(result.error).toBe('stale_version');
    expect(play.events).toHaveLength(count);
    expect(play.state.current_turn).toBe(1);
  });

  it('refuses a move on a turn no response has shown yet', () => {
    const play = new Play();
    reveal(play, 1);
    const result = play.apply({ type: 'keep', role: 1, version: play.state.version }, sec(3));
    expect(result.error).toBe('not_seen');
    expect(result.events).toEqual([]);
  });

  it.each([2, -1, 0.5, Number.NaN])('refuses action index %f (400)', (index) => {
    const play = new Play();
    reveal(play, 1);
    play.poll(1, sec(3));
    const result = play.change(1, index, sec(4));
    expect(result.error).toBe('invalid_action');
    expect(ACTION_ERROR_STATUS.invalid_action).toBe(400);
    expect(result.events).toEqual([]);
  });

  it('names its participants by id in every decision event', () => {
    const play = new Play();
    reveal(play, 1);
    play.poll(1, sec(3));
    play.keep(1, sec(4));
    play.poll(2, sec(5));
    play.keep(2, sec(6));
    const byType = (type: string): Array<string | null> => play.events.filter((e) => e.event_type === type).map((e) => e.participant_id);
    expect(byType('initial_choice')).toEqual([IDS.p1, IDS.p2]);
    expect(byType('keep')).toEqual([IDS.p1, IDS.p2]);
    expect(byType('phase')).toEqual([null, null]);
    expect(byType('end')).toEqual([null]);
    expect(play.events.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(play.state.event_seq).toBe(8);
  });
});
