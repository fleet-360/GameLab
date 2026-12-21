// Payoffs: lookups, the table from each player's point of view, the maximum payouts, and the exact
// decimal arithmetic behind payments.
import { describe, expect, it } from 'vitest';
import { formatHundredths, isValidAction, maxPayout, paymentAmount, payoffOf, payoffTable } from '../../src/engine/index.js';
import { decimalText, isPlainDecimal, sumDecimals } from '../../src/engine/decimal.js';
import type { GameRules } from '../../src/engine/types.js';
import { ASYMMETRIC, PD } from '../helpers/engine.js';

describe('payoff lookup', () => {
  it('finds the cell of an action pair', () => {
    expect(payoffOf(PD, 1, 0)).toEqual({ a1: 1, a2: 0, p1: 5, p2: 0 });
    expect(payoffOf(ASYMMETRIC, 2, 3)).toEqual({ a1: 2, a2: 3, p1: 23, p2: -32 });
  });

  it('throws for a pair with no cell, where the reference paid 0', () => {
    expect(() => payoffOf(PD, 2, 0)).toThrow(RangeError);
  });

  it('knows each player\'s own actions', () => {
    expect([0, 1, 2].map((i) => isValidAction(ASYMMETRIC, 1, i))).toEqual([true, true, true]);
    expect(isValidAction(ASYMMETRIC, 1, 3)).toBe(false);
    expect(isValidAction(ASYMMETRIC, 2, 3)).toBe(true);
    expect([-1, 0.5, Number.NaN, 4].map((i) => isValidAction(ASYMMETRIC, 2, i))).toEqual([false, false, false, false]);
  });
});

describe('the payoff table from each player\'s point of view', () => {
  it('role 1: own action, other action, own points, other points', () => {
    expect(payoffTable(PD, 1).map((r) => [r.myLabel, r.otherLabel, r.myPoints, r.otherPoints])).toEqual([
      ['שיתוף', 'שיתוף', 3, 3],
      ['שיתוף', 'בגידה', 0, 5],
      ['בגידה', 'שיתוף', 5, 0],
      ['בגידה', 'בגידה', 1, 1],
    ]);
  });

  it('role 2: the same cells seen from the other side', () => {
    expect(payoffTable(PD, 2).map((r) => [r.myAction, r.otherAction, r.myPoints, r.otherPoints])).toEqual([
      [0, 0, 3, 3],
      [0, 1, 0, 5],
      [1, 0, 5, 0],
      [1, 1, 1, 1],
    ]);
  });

  it('a 3x4 asymmetric game: 12 rows each, ordered by the player\'s own action', () => {
    const one = payoffTable(ASYMMETRIC, 1);
    const two = payoffTable(ASYMMETRIC, 2);
    expect(one).toHaveLength(12);
    expect(two).toHaveLength(12);
    expect(one.map((r) => r.myAction)).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2]);
    expect(two.map((r) => r.myAction)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
    expect(one.find((r) => r.myAction === 2 && r.otherAction === 3)).toEqual({
      myAction: 2,
      myLabel: 'למטה',
      otherAction: 3,
      otherLabel: 'מערב',
      myPoints: 23,
      otherPoints: -32,
    });
    expect(two.find((r) => r.myAction === 3 && r.otherAction === 2)).toEqual({
      myAction: 3,
      myLabel: 'מערב',
      otherAction: 2,
      otherLabel: 'למטה',
      myPoints: -32,
      otherPoints: 23,
    });
  });
});

describe('maximum payouts', () => {
  it('per player and per pair, the pair as the highest p1 + p2 in one row, times the conversion', () => {
    expect(maxPayout(PD, 0.1)).toEqual({ player1: '0.50', player2: '0.50', pair: '0.60' });
    expect(maxPayout(PD, '2')).toEqual({ player1: '10.00', player2: '10.00', pair: '12.00' });
  });

  it('the pair maximum is one row\'s total, not the sum of the two players\' maxima', () => {
    const game: GameRules = {
      actions1: ['a', 'b'],
      actions2: ['a', 'b'],
      payoffs: [
        { a1: 0, a2: 0, p1: 10, p2: 0 },
        { a1: 0, a2: 1, p1: 0, p2: 10 },
        { a1: 1, a2: 0, p1: 4, p2: 4 },
        { a1: 1, a2: 1, p1: 1, p2: 1 },
      ],
    };
    expect(maxPayout(game, 1)).toEqual({ player1: '10.00', player2: '10.00', pair: '10.00' });
  });

  it('counts a negative payoff as 0, since no payment is negative (Q13, Q29)', () => {
    // Reference: max(p1 + p2) = 18 at (2, 0), times 0.25 = 4.50. The port pays role 2 nothing
    // there, so the most one pair can be paid is role 1's 23 points.
    expect(maxPayout(ASYMMETRIC, '0.25')).toEqual({ player1: '5.75', player2: '0.00', pair: '5.75' });
    const losing: GameRules = { actions1: ['a', 'b'], actions2: ['a', 'b'], payoffs: [0, 1].flatMap((a1) => [0, 1].map((a2) => ({ a1, a2, p1: -1, p2: -2 }))) };
    expect(maxPayout(losing, 1)).toEqual({ player1: '0.00', player2: '0.00', pair: '0.00' });
  });

  it('rounds each amount once, like a payment', () => {
    expect(maxPayout(PD, '0.333333')).toEqual({ player1: '1.67', player2: '1.67', pair: '2.00' });
  });

  it('rounds a row\'s total once, so the pair figure can differ by an agora from its two payments (Q29, Q31)', () => {
    const even: GameRules = { ...PD, payoffs: PD.payoffs.map((row) => ({ ...row, p1: 1.15, p2: 1.15 })) };
    expect(maxPayout(even, '0.1')).toEqual({ player1: '0.12', player2: '0.12', pair: '0.23' });
    expect(paymentAmount('1.15', '0.1')).toBe('0.12'); // each player is paid 0.12: 0.24 for the pair
  });
});

describe('exact decimal arithmetic (Q31)', () => {
  it.each([
    ['3', '0.1', '0.30'],
    [5, 0.333333, '1.67'],
    ['0.5', '0.01', '0.01'], // 0.005 rounds up
    ['1.005', '1', '1.01'], // binary floating point would give 1.00
    ['0.004', '1', '0.00'],
    ['-2.5', '1', '0.00'], // never below 0 (Q13)
    ['0', '0.5', '0.00'],
    ['100000', '100', '10000000.00'],
    [' 7 ', 0.5, '3.50'],
  ] as const)('%s points x %s = %s', (points, conversion, amount) => {
    expect(paymentAmount(points, conversion)).toBe(amount);
  });

  it('refuses text that is not a plain decimal', () => {
    expect(() => paymentAmount('abc', 1)).toThrow(RangeError);
    expect(() => paymentAmount('1e3', 1)).toThrow(RangeError);
  });

  it('formats hundredths with two decimals', () => {
    expect([0n, 5n, -5n, 125n, 123456n].map(formatHundredths)).toEqual(['0.00', '0.05', '-0.05', '1.25', '1234.56']);
  });

  it('writes numbers as plain decimal text, the form numeric columns take', () => {
    expect([3, -1.5, 0.01, -0, 100000].map(decimalText)).toEqual(['3', '-1.5', '0.01', '0', '100000']);
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, 1e21, 1e-7]) expect(() => decimalText(value)).toThrow(RangeError);
  });

  it('adds exactly', () => {
    expect(sumDecimals(['0.1', '0.2'])).toBe('0.3');
    expect(sumDecimals([-1.5, 1])).toBe('-0.5');
    expect(sumDecimals(['2', '3'])).toBe('5');
    expect(sumDecimals([])).toBe('0');
  });

  it('checks plain decimals and their places', () => {
    expect(isPlainDecimal('1.25', 2)).toBe(true);
    expect(isPlainDecimal('1.255', 2)).toBe(false);
    expect(isPlainDecimal('-1', 2)).toBe(false);
    expect(isPlainDecimal('-1', 2, true)).toBe(true);
    expect(isPlainDecimal('1e2', 9)).toBe(false);
    expect(isPlainDecimal('.5', 9)).toBe(false);
  });
});
