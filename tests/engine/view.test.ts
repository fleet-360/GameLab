// The per-player view: exactly what one participant may see (rules 1, 2, 8 and 13; Q16, Q17, Q19).
import { describe, expect, it } from 'vitest';
import { playerView } from '../../src/engine/index.js';
import type { GameRules, Role } from '../../src/engine/types.js';
import { ASYMMETRIC, at, IDS, PD, sec, values } from '../helpers/engine.js';
import { Play, reveal } from '../helpers/play.js';

function view(play: Play, role: Role, ms: number, game: GameRules = PD): ReturnType<typeof playerView> {
  return playerView(play.state, role, game, at(ms));
}

describe('before both have chosen (rule 1)', () => {
  it('never shows the other player\'s action or points; only the version moves when they choose', () => {
    const play = new Play();
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 1, sec(3));
    const other = view(play, 2, sec(4));
    expect(other).toMatchObject({ myAction: null, otherAction: null, revealed: false, points: null });
    const before = new Play();
    before.poll(1, 0);
    before.poll(2, 0);
    // Role 2's view is the same whether role 1 has chosen or not, apart from the version.
    expect(other.version).toBeGreaterThan(view(before, 2, sec(4)).version);
    expect({ ...other, version: 0 }).toEqual({ ...view(before, 2, sec(4)), version: 0 });
    expect(view(play, 1, sec(4))).toMatchObject({ myAction: 1, otherAction: null, revealed: false, points: null, myDecision: null });
  });
});

describe('from the reveal on (Q19)', () => {
  it('shows both actions and both players\' current points to each player', () => {
    const play = new Play();
    reveal(play, 1, 1, 0);
    expect(view(play, 1, sec(3))).toMatchObject({ revealed: true, myAction: 1, otherAction: 0, points: { mine: 5, other: 0 } });
    expect(view(play, 2, sec(3))).toMatchObject({ revealed: true, myAction: 0, otherAction: 1, points: { mine: 0, other: 5 } });
  });

  it('updates the points on every turn screen after a change', () => {
    const play = new Play();
    reveal(play, 1, 1, 0);
    play.poll(1, sec(3));
    play.change(1, 0, sec(4));
    expect(view(play, 2, sec(5))).toMatchObject({ myAction: 0, otherAction: 0, points: { mine: 3, other: 3 }, changeCount: 1 });
  });

  it('shows both final actions and points on the result screen, in reactive mode', () => {
    const play = new Play();
    reveal(play, 2, 0, 1);
    play.keep(2, sec(3));
    play.poll(1, sec(4));
    play.keep(1, sec(5));
    expect(view(play, 1, sec(6))).toMatchObject({
      status: 'completed',
      phase: 'completed',
      myAction: 0,
      otherAction: 1,
      points: { mine: 0, other: 5 },
      turn: null,
      myDecision: null,
      countdown: null,
    });
  });

  it('shows both final actions and points on the result screen, in one-shot mode', () => {
    const play = new Play({ mode: 'single', game: ASYMMETRIC });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 2, sec(1));
    play.choose(2, 1, sec(2));
    expect(view(play, 2, sec(3), ASYMMETRIC)).toMatchObject({ myAction: 1, otherAction: 2, points: { mine: -12, other: 21 }, firstMover: null });
  });

  it('reads the result from the recorded final payoffs', () => {
    const play = new Play({ mode: 'single' });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 0, sec(1));
    play.choose(2, 0, sec(2));
    const recorded = { ...play.state, final_payoff1: '2.75', final_payoff2: '-1.5' };
    expect(playerView(recorded, 2, PD, at(sec(3))).points).toEqual({ mine: -1.5, other: 2.75 });
  });
});

describe('whose turn it is (rule 13)', () => {
  it('names the turn and the first mover from the viewer\'s side', () => {
    const play = new Play();
    reveal(play, 2);
    expect(view(play, 2, sec(3))).toMatchObject({ phase: 'turn', turn: 'me', firstMover: 'me' });
    expect(view(play, 1, sec(3))).toMatchObject({ phase: 'turn', turn: 'other', firstMover: 'other', myDecision: null });
    play.keep(2, sec(4));
    expect(view(play, 1, sec(5))).toMatchObject({ turn: 'me', myDecision: { phase: 'turn', secondChance: false } });
  });

  it('says what a keep leads to: a chance for the other player only before any change, from the first mover (rule 1)', () => {
    const play = new Play();
    play.poll(1, 0);
    expect(view(play, 1, sec(1)).afterKeep).toBeNull();
    reveal(play, 2);
    // Both players see the same answer: it is about the turn holder's keep.
    expect(view(play, 2, sec(3)).afterKeep).toBe('pass');
    expect(view(play, 1, sec(3)).afterKeep).toBe('pass');
    play.keep(2, sec(4));
    expect(view(play, 1, sec(5)).afterKeep).toBe('end');
    expect(view(play, 2, sec(5)).afterKeep).toBe('end');

    const changed = new Play();
    reveal(changed, 1, 1, 0);
    changed.poll(1, sec(3));
    changed.change(1, 0, sec(4));
    expect(view(changed, 2, sec(5))).toMatchObject({ turn: 'me', afterKeep: 'end' });
    changed.poll(2, sec(5));
    changed.change(2, 1, sec(6));
    expect(view(changed, 1, sec(7))).toMatchObject({ turn: 'me', afterKeep: 'end' });
  });

  it('names whose keep ended a reactive interaction, and nobody in one-shot mode', () => {
    const play = new Play();
    reveal(play, 2, 0, 1);
    play.keep(2, sec(3));
    expect(view(play, 1, sec(3)).endedBy).toBeNull();
    play.poll(1, sec(4));
    play.keep(1, sec(5));
    expect(view(play, 1, sec(6))).toMatchObject({ status: 'completed', endedBy: 'me', afterKeep: null });
    expect(view(play, 2, sec(6)).endedBy).toBe('other');

    const single = new Play({ mode: 'single' });
    single.poll(1, 0);
    single.poll(2, 0);
    single.choose(1, 0, sec(1));
    single.choose(2, 1, sec(2));
    expect(view(single, 1, sec(3))).toMatchObject({ status: 'completed', endedBy: null });
  });

  it('has no turn in the initial phase', () => {
    const play = new Play();
    play.poll(1, 0);
    expect(view(play, 1, sec(1))).toMatchObject({ phase: 'initial', turn: null, firstMover: null, myDecision: { phase: 'initial', secondChance: false } });
  });
});

describe('the countdown (rule 13, Q16)', () => {
  it('counts the viewer\'s own deadline while their decision is pending', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, sec(2));
    expect(view(play, 1, sec(5))).toMatchObject({
      serverNow: at(sec(5)).toISOString(),
      countdown: { whose: 'me', deadline: at(sec(32)).toISOString() },
      myDecision: { deadline: at(sec(32)).toISOString() },
    });
  });

  it('while waiting after the initial choice: nothing until the other player has received the decision, then their time', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.choose(1, 0, sec(3));
    expect(view(play, 1, sec(4)).countdown).toBeNull();
    play.poll(2, sec(6));
    expect(view(play, 1, sec(7)).countdown).toEqual({ whose: 'other', deadline: at(sec(36)).toISOString() });
  });

  it('restarts when the other player gets a second chance, once they see it', () => {
    const play = new Play({ decisionSeconds: 30 });
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 0, sec(3));
    play.poll(1, sec(30) + 1); // role 2's first deadline passed
    expect(view(play, 1, sec(31)).countdown).toBeNull();
    play.poll(2, sec(33));
    expect(view(play, 1, sec(34)).countdown).toEqual({ whose: 'other', deadline: at(sec(63)).toISOString() });
    expect(view(play, 2, sec(34)).myDecision).toEqual({ phase: 'initial', secondChance: true, deadline: at(sec(63)).toISOString() });
  });

  it('in the turn phase: the holder\'s deadline, for the other player once the holder has seen the turn', () => {
    const play = new Play({ decisionSeconds: 30 });
    reveal(play, 1);
    expect(view(play, 2, sec(2.5)).countdown).toBeNull();
    play.poll(1, sec(4));
    expect(view(play, 2, sec(5)).countdown).toEqual({ whose: 'other', deadline: at(sec(34)).toISOString() });
    expect(view(play, 1, sec(5)).countdown).toEqual({ whose: 'me', deadline: at(sec(34)).toISOString() });
  });

  it('shows no deadline for a pending decision no response has shown yet', () => {
    const play = new Play();
    expect(view(play, 1, 0)).toMatchObject({ countdown: null, myDecision: { phase: 'initial', deadline: null } });
  });
});

describe('an interaction cut short', () => {
  it('tells each player why it ended, and shows no decision or countdown (Q17)', () => {
    const play = new Play();
    play.poll(1, 0);
    play.choose(1, 0, sec(2));
    play.clock(sec(46));
    for (const role of [1, 2] as const) {
      expect(view(play, role, sec(47))).toMatchObject({
        status: 'incomplete',
        phase: 'cancelled',
        endReason: 'turn_not_seen',
        myDecision: null,
        countdown: null,
        turn: null,
      });
    }
  });
});

describe('what the view carries', () => {
  it('the viewer\'s own interaction number and test flag (rule 8)', () => {
    const play = new Play({ completed: [3, 1], learning: 3 });
    expect(view(play, 1, 0)).toMatchObject({ interactionNumber: 4, isTest: true });
    expect(view(play, 2, 0)).toMatchObject({ interactionNumber: 2, isTest: false });
  });

  it('the action labels and the full payoff table from the viewer\'s side (spec section 8)', () => {
    const play = new Play({ game: ASYMMETRIC });
    const two = view(play, 2, 0, ASYMMETRIC);
    expect(two.actions).toEqual({ mine: ASYMMETRIC.actions2, other: ASYMMETRIC.actions1 });
    expect(two.payoffTable).toHaveLength(12);
    expect(two.payoffTable[0]).toEqual({ myAction: 0, myLabel: 'צפון', otherAction: 0, otherLabel: 'למעלה', myPoints: -0, otherPoints: 0 });
    // Each player's rows follow their own actions (docs/port-map.md).
    expect(two.payoffTable.map((r) => r.myAction)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
  });

  it('the version to send back, the decision time and the mode', () => {
    const play = new Play({ decisionSeconds: 45, mode: 'reactive' });
    play.poll(1, 0);
    expect(view(play, 1, 0)).toMatchObject({ interactionId: IDS.interaction, role: 1, version: play.state.version, decisionSeconds: 45, mode: 'reactive' });
  });

  it('no participant ids and nothing about the other player beyond the rules', () => {
    const play = new Play();
    reveal(play, 1);
    const text = JSON.stringify(view(play, 2, sec(3)));
    expect(text).not.toContain(IDS.p1);
    expect(text).not.toContain(IDS.p2);
    expect(Object.keys(view(play, 2, sec(3))).sort()).toEqual(
      [
        'actions',
        'afterKeep',
        'changeCount',
        'countdown',
        'decisionSeconds',
        'endReason',
        'endedBy',
        'firstMover',
        'interactionId',
        'interactionNumber',
        'isTest',
        'mode',
        'myAction',
        'myDecision',
        'otherAction',
        'payoffTable',
        'phase',
        'points',
        'revealed',
        'role',
        'serverNow',
        'status',
        'turn',
        'version',
      ].sort(),
    );
  });

  it('draws nothing at random', () => {
    const play = new Play();
    play.poll(1, 0);
    play.poll(2, 0);
    play.choose(1, 0, sec(1));
    play.choose(2, 1, sec(2), values(0.3));
    expect(() => view(play, 1, sec(3))).not.toThrow();
  });
});
