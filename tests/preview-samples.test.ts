// The researcher's participant preview: every sample screen comes from the engine, for both roles
// (spec sections 3, 5 and 15), and an unfinished game shows no game screens rather than failing.
import { describe, expect, it } from 'vitest';
import { previewRules, previewSamples, previewSeconds, type PreviewGame } from '../src/lib/preview-samples.js';
import type { Role } from '../src/engine/types.js';

const PD: PreviewGame = {
  actions1: ['שיתוף', 'בגידה'],
  actions2: ['שיתוף', 'בגידה'],
  payoffs: [
    { a1: 0, a2: 0, p1: 3, p2: 3 },
    { a1: 0, a2: 1, p1: 0, p2: 5 },
    { a1: 1, a2: 0, p1: 5, p2: 0 },
    { a1: 1, a2: 1, p1: 1, p2: 1 },
  ],
  conversion: '0.5',
};

// Player 1 has three actions, player 2 two, so the two sides see different tables.
const WIDE: PreviewGame = {
  actions1: ['א', 'ב', 'ג'],
  actions2: ['X', 'Y'],
  payoffs: [0, 1, 2].flatMap((a1) => [0, 1].map((a2) => ({ a1, a2, p1: a1 * 10 + a2, p2: String(a2 * 10 + a1) }))),
};

function samples(game: PreviewGame, role: Role) {
  const result = previewSamples(game, role);
  if (!result) throw new Error('no samples');
  return result;
}

describe.each([1, 2] as const)('the preview for player %i', (role) => {
  it('walks one reactive interaction through every screen, from the viewer\'s side', () => {
    const s = samples(PD, role);
    expect(s.choose).toMatchObject({ role, phase: 'initial', myDecision: { phase: 'initial', secondChance: false }, revealed: false, myAction: null });
    expect(previewSeconds(s.choose)).toBe(24);
    expect(s.sent).toMatchObject({ phase: 'initial', myDecision: null, myAction: 0, revealed: false, otherAction: null });
    expect(previewSeconds(s.sent)).toBe(17);
    expect(s.reveal).toMatchObject({ phase: 'turn', turn: 'me', firstMover: 'me', changeCount: 0, afterKeep: 'pass', revealed: true });
    expect(s.theirTurn).toMatchObject({ phase: 'turn', turn: 'other', changeCount: 1, myAction: 1, afterKeep: 'end', myDecision: null });
    expect(s.yourTurn).toMatchObject({ phase: 'turn', turn: 'me', changeCount: 2, otherAction: 1, afterKeep: 'end' });
    expect(s.result).toMatchObject({ status: 'completed', endedBy: 'other', myAction: 0, otherAction: 1, points: { mine: 0, other: 5 } });
    expect(s.result).toMatchObject({ interactionNumber: 1, isTest: false });
  });

  it('shows the second chance after a missed first deadline (rule 6)', () => {
    const s = samples(PD, role);
    expect(s.secondChance).toMatchObject({ phase: 'initial', myDecision: { phase: 'initial', secondChance: true } });
    expect(previewSeconds(s.secondChance)).toBe(27);
  });

  it('plays one-shot mode to its reveal, with no turns (rule 2)', () => {
    const s = samples(PD, role);
    expect(s.oneShotChoose).toMatchObject({ mode: 'single', phase: 'initial', myDecision: { phase: 'initial' } });
    expect(s.oneShotReveal).toMatchObject({ mode: 'single', status: 'completed', firstMover: null, endedBy: null, myAction: 0, otherAction: 1 });
  });

  it('pays the result interaction at the game\'s rate, as the final screen shows it (rule 11)', () => {
    expect(samples(PD, role).payment).toEqual({
      amount: '0.00', interactionNumber: 1, isTest: false, myAction: 'שיתוף', otherAction: 'בגידה', points: '0', conversion: '0.5',
    });
  });

  it('gives each role its own actions and table', () => {
    const s = samples(WIDE, role);
    expect(s.choose.actions.mine).toEqual(role === 1 ? WIDE.actions1 : WIDE.actions2);
    expect(s.choose.payoffTable).toHaveLength(6);
    expect(s.yourTurn.payoffTable.find((row) => row.myAction === s.yourTurn.myAction && row.otherAction === s.yourTurn.otherAction)?.myPoints)
      .toBe(s.yourTurn.points?.mine);
  });
});

describe('an unfinished game', () => {
  it('has no game screens until every pair has numeric payoffs', () => {
    expect(previewRules({ ...PD, payoffs: PD.payoffs.slice(1) })).toBeNull();
    expect(previewSamples({ ...PD, payoffs: [{ a1: 0, a2: 0, p1: '', p2: 3 }, ...PD.payoffs.slice(1)] }, 1)).toBeNull();
    expect(previewSamples({ ...PD, actions2: ['רק אחת'] }, 2)).toBeNull();
  });

  it('pays at 1 shekel a point when the rate is not set yet', () => {
    expect(samples({ ...PD, conversion: '' }, 2).payment.conversion).toBe('1');
  });
});
