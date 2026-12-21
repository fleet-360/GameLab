// The interaction reducer beyond the six reactive scenarios: one-shot mode, the initial choice,
// deadlines and their boundary, both timeout chances, dropouts in every phase, and the end.
import { describe, expect, it } from 'vitest';
import { ACTION_ERROR_STATUS, nextLimit, reduce } from '../../src/engine/index.js';
import { otherRole } from '../../src/engine/state.js';
import { ASYMMETRIC, at, IDS, noRandom, sec, values } from '../helpers/engine.js';
import { Play, reveal } from '../helpers/play.js';

/** The event types after `start`. */
function typesAfterStart(play: Play): string[] {
  return play.types.slice(1);
}

describe('one-shot mode (rule 2)', () => {
  it('simultaneous choice, reveal, end: no turns and no first mover', () => {
    const play = new Play({ mode: 'single' });
    play.poll(1, 0);
    play.poll(2, 0);
    expect(play.choose(1, 1, sec(4)).error).toBeNull();
    expect(play.state.status).toBe('in_progress');
    const waiting = play.state.version; // what role 1's polls show while they wait
    expect(play.choose(2, 0, sec(7)).error).toBeNull(); // no random draw: noRandom would throw
    expect(play.state.version).toBeGreaterThan(waiting); // so role 1's next poll shows the result
    expect(typesAfterStart(play)).toEqual(['initial_choice', 'initial_choice', 'end']);
    expect(play.state).toMatchObject({
      status: 'completed',
      phase: 'completed',
      first_mover: null,
      current_turn: null,
      change_count: 0,
      final_action1_index: 1,
      final_action2_index: 0,
      final_payoff1: '5',
      final_payoff2: '0',
      ended_at: at(sec(7)),
    });
    expect(play.events[1]).toMatchObject({ participant_id: IDS.p1, action_index: 1, seen_at: at(0), decision_ms: 4000, metadata: { phase: 'initial', chance: 1 } });
    expect(play.events[2]).toMatchObject({ participant_id: IDS.p2, action_index: 0, seen_at: at(0), decision_ms: 7000 });
    expect(play.outcomes).toEqual({ 1: { kind: 'completed', last: false }, 2: { kind: 'completed', last: false } });
  });

  it('has no turn moves', () => {
    const play = new Play({ mode: 'single' });
    play.poll(1, 0);
    play.choose(1, 0, sec(1));
    expect(play.keep(1, sec(2)).error).toBe('not_your_turn');
    expect(play.change(1, 1, sec(2)).error).toBe('not_your_turn');
  });

  it('gives the initial timeouts of rule 6 as in reactive mode', () => {
    const play = new Play({ mode: 'single' });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 0, sec(3));
    play.poll(2, sec(20));
    play.poll(2, sec(31)); // the first deadline passed at 30 s: second chance, seen now
    expect(play.state).toMatchObject({ p2_initial_chance: 2, p2_seen_at: at(sec(31)), p2_deadline: at(sec(61)) });
    play.choose(2, 1, sec(40));
    expect(typesAfterStart(play)).toEqual(['initial_choice', 'timeout_second_chance', 'initial_choice', 'end']);
    expect(play.state.status).toBe('completed');
  });
});

describe('the initial choice (rules 3 and 4)', () => {
  it('can be made once: a second attempt is refused with 409 and writes no event', () => {
    const play = new Play();
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 0, sec(1));
    const version = play.state.version;
    const count = play.events.length;
    const again = play.choose(1, 1, sec(2));
    expect(again.error).toBe('initial_already_chosen');
    expect(ACTION_ERROR_STATUS.initial_already_chosen).toBe(409);
    expect(again.events).toEqual([]);
    expect(play.events).toHaveLength(count);
    expect(play.state).toMatchObject({ initial_action1_index: 0, current_action1_index: 0, version });
  });

  it('refuses a repeat before checking it, whatever index it sends', () => {
    const play = new Play();
    play.poll(1, 0);
    play.choose(1, 0, sec(1));
    expect(play.choose(1, 7, sec(2)).error).toBe('initial_already_chosen');
  });

  it('refuses a repeat after the turn phase opened, instead of turning it into a turn move', () => {
    const play = new Play();
    reveal(play, 1);
    play.poll(1, sec(3));
    const count = play.events.length;
    expect(play.choose(1, 1, sec(4)).error).toBe('initial_already_chosen');
    expect(play.choose(1, 0, sec(4)).error).toBe('initial_already_chosen');
    expect(play.events).toHaveLength(count);
    expect(play.state).toMatchObject({ current_turn: 1, current_action1_index: 0, change_count: 0 });
  });

  it('is refused until a response has shown the decision, and that response starts the clock', () => {
    const play = new Play();
    const refused = play.apply({ type: 'initial', role: 2, actionIndex: 0, chance: 1 }, sec(1));
    expect(refused.error).toBe('not_seen');
    expect(refused.events).toEqual([]);
    play.apply({ type: 'seen', role: 2 }, sec(1));
    expect(play.state).toMatchObject({ p2_seen_at: at(sec(1)), p2_deadline: at(sec(31)) });
    expect(play.choose(2, 0, sec(2)).error).toBeNull();
  });

  it('stamps seen_at once: later responses keep the first stamp', () => {
    const play = new Play();
    play.poll(1, sec(2));
    const version = play.state.version;
    play.poll(1, sec(5));
    expect(play.state).toMatchObject({ p1_seen_at: at(sec(2)), p1_deadline: at(sec(32)), version });
  });

  it('refuses an index outside the player\'s own actions (400)', () => {
    const play = new Play({ game: ASYMMETRIC });
    play.poll(1, 0);
    play.poll(2, 0);
    expect(play.choose(1, 3, sec(1)).error).toBe('invalid_action');
    expect(play.choose(1, 1.5, sec(1)).error).toBe('invalid_action');
    expect(play.choose(2, 3, sec(1)).error).toBeNull();
    expect(play.choose(1, 2, sec(2), values(0.25)).error).toBeNull();
  });

  it('never changes the version on a heartbeat', () => {
    const play = new Play();
    play.poll(1, 0);
    const version = play.state.version;
    play.apply({ type: 'heartbeat', role: 1 }, sec(3));
    play.apply({ type: 'heartbeat', role: 2 }, sec(4));
    expect(play.state).toMatchObject({ version, p1_last_seen_at: at(sec(3)), p2_last_seen_at: at(sec(4)) });
  });
});

describe('initial timeouts (rule 6)', () => {
  it('one player misses both chances: second chance, then excluded; the partner who chose returns to the pool', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 0, sec(5));
    play.poll(2, sec(10));
    play.poll(2, sec(20));
    play.poll(1, sec(30) + 1); // the partner's poll applies role 2's first timeout
    expect(play.events.at(-1)).toMatchObject({
      event_type: 'timeout_second_chance',
      participant_id: IDS.p2,
      action_index: null,
      is_timeout: true,
      seen_at: at(0),
      decision_ms: sec(30),
      occurred_at: at(sec(30)),
      recorded_at: at(sec(30) + 1),
      metadata: { phase: 'initial', chance: 1 },
    });
    // The second chance is for role 2 alone; its clock starts at role 2's own next response.
    expect(play.state).toMatchObject({ p2_initial_chance: 2, p2_opened_at: at(sec(30)), p2_seen_at: null, p2_deadline: null, p1_initial_chance: 1 });
    play.poll(2, sec(33));
    expect(play.state).toMatchObject({ p2_seen_at: at(sec(33)), p2_deadline: at(sec(63)) });
    play.poll(2, sec(50));
    play.poll(2, sec(62));
    play.poll(1, sec(63) + 1);
    expect(play.events.at(-1)).toMatchObject({
      event_type: 'timeout_excluded',
      participant_id: IDS.p2,
      is_timeout: true,
      seen_at: at(sec(33)),
      decision_ms: sec(30),
      occurred_at: at(sec(63)),
      metadata: { phase: 'initial', chance: 2 },
    });
    expect(play.state).toMatchObject({ status: 'incomplete', phase: 'cancelled', end_reason: 'missed_both_chances', ended_at: at(sec(63)) });
    expect(play.outcomes).toEqual({ 1: { kind: 'returned' }, 2: { kind: 'excluded', reason: 'missed_both_chances' } });
    expect(typesAfterStart(play)).toEqual(['initial_choice', 'timeout_second_chance', 'timeout_excluded']);
  });

  it('both players miss both chances: both get a second chance, then both are excluded', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.clock(sec(30) + 1);
    expect(typesAfterStart(play)).toEqual(['timeout_second_chance', 'timeout_second_chance']);
    expect(play.after(1).map((e) => e.participant_id)).toEqual([IDS.p1, IDS.p2]);
    play.poll(1, sec(32));
    play.poll(2, sec(32));
    play.poll(1, sec(50));
    play.poll(2, sec(50));
    play.clock(sec(62) + 1);
    expect(typesAfterStart(play)).toEqual(['timeout_second_chance', 'timeout_second_chance', 'timeout_excluded', 'timeout_excluded']);
    expect(play.after(3).map((e) => [e.participant_id, e.occurred_at])).toEqual([
      [IDS.p1, at(sec(62))],
      [IDS.p2, at(sec(62))],
    ]);
    expect(play.state).toMatchObject({ end_reason: 'missed_both_chances', ended_at: at(sec(62)) });
    expect(play.outcomes).toEqual({
      1: { kind: 'excluded', reason: 'missed_both_chances' },
      2: { kind: 'excluded', reason: 'missed_both_chances' },
    });
  });

  it('excludes a player only once their own deadline has passed: the other, still on the clock, returns to the pool', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, sec(10));
    play.poll(1, sec(31)); // role 1: second chance at 30 s, seen at 31 s, deadline 61 s
    play.poll(2, sec(41)); // role 2: second chance at 40 s, seen at 41 s, deadline 71 s
    play.poll(1, sec(55));
    play.poll(2, sec(55));
    play.clock(sec(61) + 1);
    expect(typesAfterStart(play)).toEqual(['timeout_second_chance', 'timeout_second_chance', 'timeout_excluded']);
    expect(play.events.at(-1)?.participant_id).toBe(IDS.p1);
    expect(play.outcomes).toEqual({ 1: { kind: 'excluded', reason: 'missed_both_chances' }, 2: { kind: 'returned' } });
  });

  it('a choice on the second chance records chance 2 and the second seen stamp', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(2, 1, sec(2));
    play.poll(1, sec(35)); // second chance seen at 35 s
    play.choose(1, 0, sec(44), values(0.9));
    expect(play.events.at(-2)).toMatchObject({
      event_type: 'initial_choice',
      participant_id: IDS.p1,
      seen_at: at(sec(35)),
      decision_ms: sec(9),
      metadata: { phase: 'initial', chance: 2 },
    });
    expect(play.state).toMatchObject({ phase: 'turn', first_mover: 2 });
  });
});

describe('a click made on the first chance (rule 6)', () => {
  it('is refused once the player\'s own poll has opened and shown the second chance', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(2, 0, sec(5));
    play.poll(1, sec(25));
    play.poll(1, sec(30) + 50); // the countdown-zero poll: the timeout, then the second chance's seen stamp
    expect(play.state).toMatchObject({ p1_initial_chance: 2, p1_seen_at: at(sec(30) + 50) });
    const count = play.events.length;
    const late = play.choose(1, 1, sec(30) + 100, noRandom, 1); // clicked on the first chance's screen
    expect(late.error).toBe('stale_chance');
    expect(ACTION_ERROR_STATUS.stale_chance).toBe(409);
    expect(play.events).toHaveLength(count);
    expect(play.state).toMatchObject({ initial_action1_index: null, p1_initial_chance: 2, p1_seen_at: at(sec(30) + 50) });
    // That reply showed the second chance, so the next click is made on it and counts.
    expect(play.choose(1, 1, sec(31), values(0.25)).error).toBeNull();
    expect(play.events.at(-2)).toMatchObject({ event_type: 'initial_choice', seen_at: at(sec(30) + 50), decision_ms: 950, metadata: { chance: 2 } });
  });

  it('refuses a choice for the second chance while the first is still open', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    const count = play.events.length;
    expect(play.choose(1, 1, sec(5), noRandom, 2).error).toBe('stale_chance');
    expect(play.events).toHaveLength(count);
    expect(play.choose(1, 1, sec(6)).error).toBeNull();
  });

  it('reports a repeat as a repeat, whatever chance it sends (rule 4)', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.choose(1, 1, sec(5));
    expect(play.choose(1, 1, sec(6), noRandom, 2).error).toBe('initial_already_chosen');
  });

  it('refuses it in one-shot mode too', () => {
    const play = new Play({ mode: 'single', decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(1, sec(30) + 50);
    expect(play.choose(1, 1, sec(30) + 100, noRandom, 1).error).toBe('stale_chance');
    expect(play.types.at(-1)).toBe('timeout_second_chance');
  });
});

describe('each player has their own deadline (rule 3)', () => {
  it('two players with different deadlines: one gets a second chance while the other still chooses in time', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0); // deadline 30 s
    play.poll(2, sec(12)); // deadline 42 s
    play.poll(2, sec(30) + 500); // applies role 1's first timeout only
    expect(play.state).toMatchObject({ p1_initial_chance: 2, p2_initial_chance: 1, p2_deadline: at(sec(42)) });
    play.poll(1, sec(35)); // role 1's second chance: deadline 65 s
    expect(play.choose(2, 1, sec(41)).error).toBeNull();
    expect(play.events.at(-1)).toMatchObject({ participant_id: IDS.p2, seen_at: at(sec(12)), decision_ms: sec(29), metadata: { chance: 1 } });
    expect(play.choose(1, 0, sec(60), values(0.1)).error).toBeNull();
    expect(typesAfterStart(play)).toEqual(['timeout_second_chance', 'initial_choice', 'initial_choice', 'phase']);
  });
});

describe('the deadline boundary (Q11, Q25)', () => {
  it('accepts an initial choice made exactly at the deadline', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    expect(play.choose(1, 1, sec(30)).error).toBeNull();
    expect(play.events.at(-1)).toMatchObject({ event_type: 'initial_choice', decision_ms: sec(30) });
  });

  it('applies the timeout to a choice 1 ms after it: the reply shows the second chance and starts its clock', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    const late = play.choose(1, 1, sec(30) + 1); // made on the first chance
    expect(late.error).toBe('stale_chance');
    expect(typesAfterStart(play)).toEqual(['timeout_second_chance']);
    expect(play.state).toMatchObject({ initial_action1_index: null, p1_initial_chance: 2, p1_seen_at: at(sec(30) + 1), p1_deadline: at(sec(60) + 1) });
    expect(play.choose(1, 1, sec(31)).error).toBeNull();
    expect(play.events.at(-1)).toMatchObject({ seen_at: at(sec(30) + 1), decision_ms: 999, metadata: { chance: 2 } });
  });

  it('accepts a turn move made exactly at the deadline', () => {
    const play = new Play({ decisionSeconds: 30 });
    reveal(play, 2); // role 2's turn, seen at 2 s: deadline 32 s
    expect(play.keep(2, sec(32)).error).toBeNull();
    expect(play.types.at(-2)).toBe('keep');
  });

  it('turns a turn move 1 ms after the deadline into a timeout and refuses the move', () => {
    const play = new Play({ decisionSeconds: 30 });
    reveal(play, 2);
    const late = play.keep(2, sec(32) + 1);
    expect(late.error).toBe('not_your_turn'); // the timeout passed the turn to role 1
    expect(play.after(4).map((e) => e.event_type)).toEqual(['timeout', 'phase']);
    expect(play.state.current_turn).toBe(1);
  });

  it('a late move after a change ends the interaction instead: the reply says it ended', () => {
    const play = new Play({ decisionSeconds: 30 });
    reveal(play, 2);
    play.change(2, 1, sec(5));
    play.poll(1, sec(6)); // deadline 36 s
    expect(play.change(1, 1, sec(36) + 1).error).toBe('ended');
    expect(play.after(4).map((e) => e.event_type)).toEqual(['change', 'phase', 'timeout', 'end']);
    expect(ACTION_ERROR_STATUS.ended).toBe(409);
  });

  it('the 45 s unseen limit passes only once exceeded', () => {
    const play = new Play();
    play.clock(sec(45));
    expect(play.state.status).toBe('in_progress');
    play.poll(1, sec(45)); // in time: seen now
    play.clock(sec(45) + 1);
    expect(play.state).toMatchObject({ status: 'incomplete', end_reason: 'turn_not_seen' });
    expect(play.events.at(-1)).toMatchObject({ event_type: 'disconnect', participant_id: IDS.p2, occurred_at: at(sec(45)) });
  });

  it('the 40 s heartbeat limit passes only once exceeded', () => {
    const play = new Play({ decisionSeconds: 60 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(2, 0, sec(1));
    play.apply({ type: 'heartbeat', role: 2 }, sec(40));
    play.clock(sec(40));
    expect(play.state.status).toBe('in_progress');
    play.clock(sec(40) + 1);
    expect(play.state).toMatchObject({ status: 'incomplete', end_reason: 'no_heartbeat', ended_at: at(sec(40)) });
  });
});

describe('a decision never received (Q1)', () => {
  it.each([5, 30, 3600])('has no deadline: with %i s to decide, the player is dropped as turn_not_seen 45 s after the start', (seconds) => {
    const play = new Play({ decisionSeconds: seconds });
    play.poll(1, 0);
    play.choose(1, 1, sec(2));
    play.poll(1, sec(30));
    expect(play.state.p2_deadline).toBeNull();
    play.clock(sec(45));
    expect(play.state.status).toBe('in_progress');
    play.clock(sec(45) + 1);
    expect(typesAfterStart(play)).toEqual(['initial_choice', 'disconnect']);
    expect(play.events.at(-1)).toMatchObject({
      participant_id: IDS.p2,
      is_timeout: false,
      seen_at: null,
      decision_ms: null,
      occurred_at: at(sec(45)),
      recorded_at: at(sec(45) + 1),
      metadata: { phase: 'initial', reason: 'turn_not_seen' },
    });
    expect(play.state).toMatchObject({ status: 'incomplete', phase: 'cancelled', end_reason: 'turn_not_seen', ended_at: at(sec(45)) });
    expect(play.outcomes).toEqual({ 1: { kind: 'returned' }, 2: { kind: 'dropped', reason: 'turn_not_seen' } });
  });
});

/** Rows of the Q27 table: both see the initial decision at 0 s, one chooses at 1 s, the other's last call is at `last` s. */
const LEAVERS = [
  { decision: 10, last: 0, end: 40 },
  { decision: 20, last: 0, end: 40 },
  { decision: 30, last: 0, end: 40 },
  { decision: 39, last: 0, end: 40 },
  { decision: 40, last: 0, end: 40 },
  { decision: 60, last: 0, end: 40 },
  { decision: 60, last: 30, end: 70 },
  { decision: 120, last: 30, end: 70 },
];

describe.each([1, 2] as const)('a player who leaves during the initial choice, as role %i (Q27)', (leaver) => {
  function run(decision: number, last: number, ms: number): Play {
    const play = new Play({ decisionSeconds: decision });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(otherRole(leaver), 0, sec(1));
    if (last > 0) play.poll(leaver, sec(last));
    play.clock(ms);
    return play;
  }

  it.each(LEAVERS)('with $decision s to decide and the last call at $last s, the partner is released at $end s', ({ decision, last, end }) => {
    expect(run(decision, last, sec(end)).state.status).toBe('in_progress');
    // A missed first deadline still opens a second chance, but the 40 s silence limit keeps counting.
    const types = decision < end ? ['initial_choice', 'timeout_second_chance', 'disconnect'] : ['initial_choice', 'disconnect'];
    for (const ms of [sec(end) + 1, sec(1000)]) {
      const play = run(decision, last, ms);
      expect(typesAfterStart(play)).toEqual(types);
      expect(play.events.at(-1)).toMatchObject({
        event_type: 'disconnect',
        participant_id: IDS[`p${leaver}`],
        occurred_at: at(sec(end)),
        recorded_at: at(ms),
        metadata: { phase: 'initial', reason: 'no_heartbeat' },
      });
      expect(play.state).toMatchObject({ status: 'incomplete', phase: 'cancelled', end_reason: 'no_heartbeat', ended_at: at(sec(end)) });
      expect(play.outcomes?.[leaver]).toEqual({ kind: 'dropped', reason: 'no_heartbeat' });
      expect(play.outcomes?.[otherRole(leaver)]).toEqual({ kind: 'returned' });
    }
  });

  it.each([10, 30, 60, 120])('a player who keeps polling with %i s to decide still gets the second chance, with a fresh deadline', (decision) => {
    const play = new Play({ decisionSeconds: decision });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(otherRole(leaver), 0, sec(1));
    for (let t = sec(10); t <= sec(decision + 10); t += sec(10)) play.poll(leaver, t);
    // The deadline passed at `decision` s; the poll 10 s later showed the second chance.
    expect(play.state).toMatchObject({
      status: 'in_progress',
      [`p${leaver}_initial_chance`]: 2,
      [`p${leaver}_opened_at`]: at(sec(decision)),
      [`p${leaver}_seen_at`]: at(sec(decision + 10)),
      [`p${leaver}_deadline`]: at(sec(2 * decision + 10)),
    });
    for (let t = sec(decision + 20); t <= sec(2 * decision); t += sec(10)) play.poll(leaver, t);
    expect(play.choose(leaver, 1, sec(2 * decision + 10), values(0.1)).error).toBeNull(); // exactly at the new deadline
    expect(typesAfterStart(play)).toEqual(['initial_choice', 'timeout_second_chance', 'initial_choice', 'phase']);
  });
});

describe('a player who goes silent during the initial choice (Q2, Q12)', () => {
  it('a call without a seen stamp 5 s after a missed deadline: both limits of the unseen second chance fall together, and the silence limit applies first', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(2, 0, sec(1));
    play.apply({ type: 'heartbeat', role: 1 }, sec(35)); // applies the deadline at 30 s; nothing shows the second chance
    expect(nextLimit(play.state)).toEqual({ role: 1, kind: 'silent', at: at(sec(75)).getTime() });
    play.clock(sec(75) + 1);
    expect(play.events.at(-1)).toMatchObject({ participant_id: IDS.p1, occurred_at: at(sec(75)), metadata: { reason: 'no_heartbeat' } });
    expect(play.state).toMatchObject({ end_reason: 'no_heartbeat', ended_at: at(sec(75)) });
  });

  it('a second chance never shown to a player who has no heartbeat counts the silence from the first seen stamp', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.apply({ type: 'seen', role: 1 }, sec(2)); // no heartbeat: only possible through the reducer itself
    play.clock(sec(32) + 1); // the deadline opens the second chance
    expect(nextLimit(play.state)).toEqual({ role: 1, kind: 'silent', at: at(sec(42)).getTime() });
  });

  it('with 60 s to decide: dropped as no_heartbeat 40 s after the last call, before the deadline', () => {
    const play = new Play({ decisionSeconds: 60 });
    play.poll(1, 0);
    play.poll(1, sec(10)); // last call
    play.poll(2, 0);
    play.choose(2, 0, sec(3));
    play.clock(sec(100)); // a late sweep: the dropout still takes effect at 50 s
    expect(typesAfterStart(play)).toEqual(['initial_choice', 'disconnect']);
    expect(play.events.at(-1)).toMatchObject({
      participant_id: IDS.p1,
      occurred_at: at(sec(50)),
      recorded_at: at(sec(100)),
      metadata: { phase: 'initial', reason: 'no_heartbeat' },
    });
    expect(play.state).toMatchObject({ end_reason: 'no_heartbeat', ended_at: at(sec(50)) });
  });

  it('with exactly 40 s to decide: deadline and heartbeat limit fall together, and the dropout applies first (Q26)', () => {
    const play = new Play({ decisionSeconds: 40 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(2, 0, sec(3));
    play.clock(sec(40) + 1);
    expect(typesAfterStart(play)).toEqual(['initial_choice', 'disconnect']);
    expect(play.state.end_reason).toBe('no_heartbeat');
  });

  it('a player who keeps polling is never dropped, however long they take', () => {
    const play = new Play({ decisionSeconds: 120 });
    play.poll(1, 0);
    play.poll(2, 0);
    for (let t = sec(30); t <= sec(120); t += sec(30)) {
      play.poll(1, t);
      play.poll(2, t);
    }
    expect(play.state.status).toBe('in_progress');
    expect(play.choose(1, 0, sec(120)).error).toBeNull();
  });
});

describe('both players silent (Q20)', () => {
  it('both silent from the same moment: both dropped, each with their own event', () => {
    const play = new Play({ decisionSeconds: 60 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.clock(sec(50));
    expect(typesAfterStart(play)).toEqual(['disconnect', 'disconnect']);
    expect(play.after(1).map((e) => [e.participant_id, e.occurred_at, e.metadata.reason])).toEqual([
      [IDS.p1, at(sec(40)), 'no_heartbeat'],
      [IDS.p2, at(sec(40)), 'no_heartbeat'],
    ]);
    expect(play.outcomes).toEqual({ 1: { kind: 'dropped', reason: 'no_heartbeat' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
  });

  it('found late, both still get one event each: a dropout is never followed by an unseen second chance', () => {
    const play = new Play({ decisionSeconds: 60 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.clock(sec(86)); // 45 s after both dropouts
    expect(play.after(1).map((e) => [e.participant_id, e.occurred_at, e.metadata.reason])).toEqual([
      [IDS.p1, at(sec(40)), 'no_heartbeat'],
      [IDS.p2, at(sec(40)), 'no_heartbeat'],
    ]);
    expect(play.outcomes).toEqual({ 1: { kind: 'dropped', reason: 'no_heartbeat' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
  });

  it('each player is judged on their own limit when the dropout is detected', () => {
    const early = new Play({ decisionSeconds: 60 });
    early.poll(1, 0);
    early.poll(2, sec(5));
    early.clock(sec(44)); // role 2's limit (45 s) has not passed yet
    expect(early.outcomes).toEqual({ 1: { kind: 'dropped', reason: 'no_heartbeat' }, 2: { kind: 'returned' } });

    const late = new Play({ decisionSeconds: 60 });
    late.poll(1, 0);
    late.poll(2, sec(5));
    late.clock(sec(46));
    expect(late.outcomes).toEqual({ 1: { kind: 'dropped', reason: 'no_heartbeat' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
    expect(late.after(1).map((e) => e.occurred_at)).toEqual([at(sec(40)), at(sec(45))]);
    // ended_at and end_reason come from the earliest limit.
    expect(late.state).toMatchObject({ ended_at: at(sec(40)), end_reason: 'no_heartbeat' });
  });

  it('different reasons: the end reason is the earliest one', () => {
    const play = new Play({ decisionSeconds: 60 });
    play.poll(2, 0); // role 1 never receives the decision: 45 s; role 2 silent: 40 s
    play.clock(sec(50));
    expect(play.after(1).map((e) => [e.participant_id, e.metadata.reason])).toEqual([
      [IDS.p2, 'no_heartbeat'],
      [IDS.p1, 'turn_not_seen'],
    ]);
    expect(play.state.end_reason).toBe('no_heartbeat');
    expect(play.outcomes).toEqual({ 1: { kind: 'dropped', reason: 'turn_not_seen' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
  });

  it('a first deadline that passed after the dropout is recorded, but opens nothing (Q27)', () => {
    const play = new Play({ decisionSeconds: 60 });
    play.poll(1, 0);
    play.poll(2, 0); // role 2 goes silent: 40 s
    play.poll(1, sec(30)); // role 1's deadline is 60 s, their own heartbeat limit 70 s
    play.clock(sec(65)); // the first call after both: a call between 40 s and 60 s would have ended it first
    expect(play.after(1).map((e) => [e.event_type, e.participant_id, e.occurred_at])).toEqual([
      ['disconnect', IDS.p2, at(sec(40))],
      ['timeout_second_chance', IDS.p1, at(sec(60))],
    ]);
    expect(play.outcomes).toEqual({ 1: { kind: 'returned' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
    expect(play.state).toMatchObject({ p1_initial_chance: 1, p1_opened_at: null, end_reason: 'no_heartbeat' });
  });

  it('the second chance a passed first deadline would have opened is never shown: once 40 s pass after their last call, that player is dropped too (Q27)', () => {
    const run = (ms: number): Play => {
      const play = new Play({ decisionSeconds: 60 });
      play.poll(1, 0);
      play.poll(2, 0); // role 2 goes silent: 40 s
      play.poll(1, sec(30)); // role 1's last call: deadline 60 s, then a second chance nobody shows; silent from 70 s
      play.clock(ms);
      return play;
    };
    expect(run(sec(70)).outcomes).toEqual({ 1: { kind: 'returned' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
    const late = run(sec(70) + 1);
    expect(late.after(1).map((e) => [e.event_type, e.participant_id, e.occurred_at, e.metadata.reason])).toEqual([
      ['disconnect', IDS.p2, at(sec(40)), 'no_heartbeat'],
      ['timeout_second_chance', IDS.p1, at(sec(60)), undefined],
      ['disconnect', IDS.p1, at(sec(70)), 'no_heartbeat'],
    ]);
    expect(late.after(1).at(-1)?.metadata).toEqual({ phase: 'initial', reason: 'no_heartbeat' });
    expect(late.outcomes).toEqual({ 1: { kind: 'dropped', reason: 'no_heartbeat' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
    expect(late.state).toMatchObject({ ended_at: at(sec(40)), end_reason: 'no_heartbeat', p1_initial_chance: 1 });
  });

  it('the same after an exclusion: the other player\'s unseen second chance ends 40 s after their last call', () => {
    const run = (ms: number): Play => {
      const play = new Play({ decisionSeconds: 5 });
      play.poll(1, 0);
      play.poll(1, sec(5) + 100); // role 1's second chance: deadline 10.1 s, missed
      play.poll(2, sec(6)); // role 2's first deadline 11 s; their last call: silent from 46 s
      play.clock(ms);
      return play;
    };
    expect(run(sec(46)).outcomes).toEqual({ 1: { kind: 'excluded', reason: 'missed_both_chances' }, 2: { kind: 'returned' } });
    const late = run(sec(100));
    expect(late.after(2).map((e) => [e.event_type, e.participant_id, e.occurred_at])).toEqual([
      ['timeout_excluded', IDS.p1, at(sec(10) + 100)],
      ['timeout_second_chance', IDS.p2, at(sec(11))],
      ['disconnect', IDS.p2, at(sec(46))],
    ]);
    expect(late.outcomes).toEqual({ 1: { kind: 'excluded', reason: 'missed_both_chances' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
    expect(late.state).toMatchObject({ ended_at: at(sec(10) + 100), end_reason: 'missed_both_chances' });
  });

  it('after an ending, a call without a seen stamp after the first deadline still counts: the unseen limit can come first (Q27)', () => {
    // Role 2 goes silent at 0 s; role 1's call at 40 s carries no seen stamp, so their second
    // chance (from 30 s) is never shown: unseen at 75 s, silent at 80 s.
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(2, 0, sec(1));
    play.poll(2, sec(20));
    play.apply({ type: 'heartbeat', role: 1 }, sec(25));
    play.clock(sec(200));
    expect(play.after(2).map((e) => [e.event_type, e.participant_id, e.occurred_at, e.metadata.reason])).toEqual([
      ['timeout_second_chance', IDS.p1, at(sec(30)), undefined],
      ['disconnect', IDS.p1, at(sec(65)), 'no_heartbeat'],
    ]);
  });

  it('a second deadline that passed after the dropout excludes that player', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.poll(1, sec(31)); // role 1: second chance seen at 31 s, deadline 61 s
    play.poll(2, sec(31)); // role 2: second chance seen at 31 s
    play.poll(1, sec(45)); // role 2 then goes silent: 71 s; role 1's second deadline 61 s comes first
    play.clock(sec(80));
    expect(play.after(3).map((e) => [e.event_type, e.participant_id])).toEqual([
      ['timeout_excluded', IDS.p1],
      ['timeout_excluded', IDS.p2],
    ]);
  });

  it('found late, an excluded player stays excluded: no unseen second chance after a second deadline', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.poll(1, sec(31));
    play.poll(2, sec(31));
    play.poll(1, sec(45));
    play.clock(sec(107)); // 46 s after role 2's second deadline
    expect(play.after(3).map((e) => [e.event_type, e.participant_id])).toEqual([
      ['timeout_excluded', IDS.p1],
      ['timeout_excluded', IDS.p2],
    ]);
    expect(play.outcomes).toEqual({
      1: { kind: 'excluded', reason: 'missed_both_chances' },
      2: { kind: 'excluded', reason: 'missed_both_chances' },
    });
  });
});

describe('a dropout in every phase (rule 7)', () => {
  it('the first mover never sees the turn: turn_not_seen 45 s after the reveal', () => {
    const play = new Play();
    reveal(play, 1);
    play.poll(2, sec(20));
    play.poll(2, sec(40));
    play.poll(2, sec(47) + 1);
    expect(play.events.at(-1)).toMatchObject({ event_type: 'disconnect', participant_id: IDS.p1, occurred_at: at(sec(47)), metadata: { phase: 'turn', reason: 'turn_not_seen' } });
    expect(play.state).toMatchObject({ status: 'incomplete', end_reason: 'turn_not_seen', ended_at: at(sec(47)) });
    expect(play.outcomes).toEqual({ 1: { kind: 'dropped', reason: 'turn_not_seen' }, 2: { kind: 'returned' } });
  });

  it('the turn holder stops sending heartbeats: no_heartbeat 40 s later, before the deadline', () => {
    const play = new Play({ decisionSeconds: 90 });
    reveal(play, 2); // role 2 saw the turn at 2 s
    play.poll(2, sec(10)); // last call
    play.poll(1, sec(49));
    expect(play.state.status).toBe('in_progress');
    play.poll(1, sec(50) + 1);
    expect(play.events.at(-1)).toMatchObject({ event_type: 'disconnect', participant_id: IDS.p2, occurred_at: at(sec(50)), metadata: { phase: 'turn', reason: 'no_heartbeat' } });
    expect(play.outcomes).toEqual({ 1: { kind: 'returned' }, 2: { kind: 'dropped', reason: 'no_heartbeat' } });
  });

  it('the second player never sees their turn after the first mover keeps', () => {
    const play = new Play();
    reveal(play, 1);
    play.poll(1, sec(3));
    play.keep(1, sec(4));
    play.poll(1, sec(30));
    play.clock(sec(49) + 1);
    expect(play.events.at(-1)).toMatchObject({ participant_id: IDS.p2, occurred_at: at(sec(49)), metadata: { reason: 'turn_not_seen' } });
  });

  it('the other player never sees their turn after a change', () => {
    const play = new Play();
    reveal(play, 2);
    play.change(2, 1, sec(5));
    play.clock(sec(50) + 1);
    expect(play.after(4).map((e) => e.event_type)).toEqual(['change', 'phase', 'disconnect']);
    expect(play.outcomes).toEqual({ 1: { kind: 'dropped', reason: 'turn_not_seen' }, 2: { kind: 'returned' } });
  });

  it('a silent player on their second chance', () => {
    const play = new Play({ decisionSeconds: 60 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(2, 0, sec(1));
    play.poll(1, sec(30));
    play.poll(1, sec(50));
    play.poll(1, sec(61)); // second chance seen at 61 s, then silent
    play.clock(sec(101) + 1);
    expect(typesAfterStart(play)).toEqual(['initial_choice', 'timeout_second_chance', 'disconnect']);
    expect(play.events.at(-1)).toMatchObject({ occurred_at: at(sec(101)), metadata: { reason: 'no_heartbeat' } });
  });

  it('the player waiting for the other\'s turn is never dropped for their own silence', () => {
    const play = new Play({ decisionSeconds: 120 });
    reveal(play, 2);
    for (let t = sec(10); t <= sec(110); t += sec(10)) play.poll(2, t);
    expect(play.state.status).toBe('in_progress');
    expect(play.keep(2, sec(115)).error).toBeNull();
  });

  it('a dropout in one-shot mode', () => {
    const play = new Play({ mode: 'single' });
    play.poll(1, 0);
    play.choose(1, 0, sec(1));
    play.clock(sec(45) + 1);
    expect(play.outcomes).toEqual({ 1: { kind: 'returned' }, 2: { kind: 'dropped', reason: 'turn_not_seen' } });
  });
});

describe('a chain of limits applied by one late call', () => {
  it('applies every due transition in order, each at its own moment', () => {
    const play = new Play({ decisionSeconds: 10 });
    reveal(play, 2); // role 2's turn seen at 2 s: deadline 12 s
    play.clock(sec(200));
    // timeout at 12 s passes the turn; role 1 never sees it: turn_not_seen at 57 s.
    expect(play.after(4).map((e) => [e.event_type, e.occurred_at])).toEqual([
      ['timeout', at(sec(12))],
      ['phase', at(sec(12))],
      ['disconnect', at(sec(57))],
    ]);
    expect(play.after(4).every((e) => e.recorded_at.getTime() === at(sec(200)).getTime())).toBe(true);
  });

  it('reports the next limit, and none once ended', () => {
    const play = new Play({ decisionSeconds: 30 });
    expect(nextLimit(play.state)).toEqual({ role: 1, kind: 'unseen', at: at(sec(45)).getTime() });
    play.poll(1, 0);
    play.poll(2, sec(1));
    expect(nextLimit(play.state)).toEqual({ role: 1, kind: 'deadline', at: at(sec(30)).getTime() });
    play.choose(1, 0, sec(2));
    expect(nextLimit(play.state)).toEqual({ role: 2, kind: 'deadline', at: at(sec(31)).getTime() });
    play.clock(sec(200));
    expect(nextLimit(play.state)).toBeNull();
  });
});

describe('after the end', () => {
  function ended(): Play {
    const play = new Play({ mode: 'single' });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 0, sec(1));
    play.choose(2, 0, sec(2));
    return play;
  }

  it('a heartbeat writes nothing (Q21)', () => {
    const play = ended();
    const before = play.state;
    play.apply({ type: 'heartbeat', role: 1 }, sec(5));
    play.apply({ type: 'seen', role: 1 }, sec(5));
    play.clock(sec(500));
    expect(play.state).toEqual(before);
  });

  it('every action is refused with ended and writes no event', () => {
    const play = ended();
    const count = play.events.length;
    expect(play.choose(1, 1, sec(5)).error).toBe('ended');
    expect(play.keep(1, sec(5)).error).toBe('ended');
    expect(play.change(2, 1, sec(5)).error).toBe('ended');
    expect(play.events).toHaveLength(count);
  });
});

describe('a 3x4 asymmetric game', () => {
  it('plays to the end with each side\'s own actions and payoffs', () => {
    const play = new Play({ game: ASYMMETRIC });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 2, sec(1));
    play.choose(2, 3, sec(2), values(0.2)); // role 1 moves first
    play.poll(1, sec(3));
    expect(play.change(1, 3, sec(4)).error).toBe('invalid_action'); // role 1 has 3 actions
    expect(play.change(1, 1, sec(4)).error).toBeNull();
    play.poll(2, sec(5));
    expect(play.keep(2, sec(6)).error).toBeNull();
    expect(play.state).toMatchObject({
      status: 'completed',
      final_action1_index: 1,
      final_action2_index: 3,
      final_payoff1: '13',
      final_payoff2: '-31',
      change_count: 1,
    });
  });
});

describe('purity', () => {
  it('never changes the row it is given, and passes other columns through', () => {
    const play = new Play();
    play.poll(1, 0);
    const row = { ...play.state, pair_id: 'kept', updated_at: at(-1) };
    const copy = structuredClone(row);
    const result = reduce(row, { type: 'initial', role: 1, actionIndex: 1, chance: 1 }, at(sec(1)), noRandom, play.game);
    expect(row).toEqual(copy);
    expect(result.state).toMatchObject({ pair_id: 'kept', updated_at: at(-1), initial_action1_index: 1 });
  });

  it('refuses a random source outside [0, 1)', () => {
    const play = new Play();
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 0, sec(1));
    expect(() => play.choose(2, 0, sec(2), values(1))).toThrow(RangeError);
  });
});
