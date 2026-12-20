// The payment draw (rule 11, Q13, Q31, Q32).
import { describe, expect, it } from 'vitest';
import { drawPayment, type PaymentInteraction } from '../../src/engine/index.js';
import { seeded, values } from '../helpers/engine.js';

const ME = 'me';

/** A completed interaction of mine: my own number, my flag and my points, on either side. */
function mine(id: string, number: number, points: string, options: { test?: boolean; side?: 1 | 2; status?: PaymentInteraction['status'] } = {}): PaymentInteraction {
  const side = options.side ?? (number % 2 === 0 ? 2 : 1);
  const isTest = options.test ?? false;
  const status = options.status ?? 'completed';
  const done = status === 'completed';
  return {
    id,
    status,
    participant1_id: side === 1 ? ME : 'other',
    participant2_id: side === 2 ? ME : 'other',
    participant1_interaction_number: side === 1 ? number : 9,
    participant2_interaction_number: side === 2 ? number : 9,
    participant1_is_test: side === 1 ? isTest : true,
    participant2_is_test: side === 2 ? isTest : true,
    final_payoff1: done ? (side === 1 ? points : '100') : null,
    final_payoff2: done ? (side === 2 ? points : '100') : null,
  };
}

const HISTORY: PaymentInteraction[] = [
  mine('test', 4, '7.5', { test: true }),
  mine('l3', 3, '2'),
  mine('l1', 1, '3'),
  mine('l2', 2, '-4'),
  mine('cut', 2, '0', { status: 'incomplete' }),
  { ...mine('theirs', 1, '50'), participant1_id: 'x', participant2_id: 'y' },
];

describe('the 80/20 draw (rule 11)', () => {
  it('pays the test interaction when the draw is below 0.8', () => {
    expect(drawPayment(ME, HISTORY, '0.5', values(0))).toEqual({ payment_interaction_id: 'test', payment_amount: '3.75' });
    expect(drawPayment(ME, HISTORY, '0.5', values(0.7999)).payment_interaction_id).toBe('test');
  });

  it('from 0.8 on, a uniform pick among the completed learning interactions, by the player\'s own number (Q32)', () => {
    expect(drawPayment(ME, HISTORY, '0.5', values(0.8, 0)).payment_interaction_id).toBe('l1');
    expect(drawPayment(ME, HISTORY, '0.5', values(0.9, 0.34)).payment_interaction_id).toBe('l2');
    expect(drawPayment(ME, HISTORY, '0.5', values(0.99, 0.99)).payment_interaction_id).toBe('l3');
  });

  it('draws about 80% test and 20% learning with a seeded source', () => {
    const rng = seeded(2026);
    const counts = new Map<string, number>();
    const draws = 20000;
    for (let i = 0; i < draws; i++) {
      const { payment_interaction_id: id } = drawPayment(ME, HISTORY, 1, rng);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    expect([...counts.keys()].sort()).toEqual(['l1', 'l2', 'l3', 'test']);
    expect(Math.abs((counts.get('test') ?? 0) / draws - 0.8)).toBeLessThan(0.01);
    for (const id of ['l1', 'l2', 'l3']) expect(Math.abs((counts.get(id) ?? 0) / draws - 0.2 / 3)).toBeLessThan(0.01);
  });

  it('repeats exactly with the same seed', () => {
    const run = (): string[] => {
      const rng = seeded(11);
      return Array.from({ length: 50 }, () => drawPayment(ME, HISTORY, 1, rng).payment_interaction_id);
    };
    expect(run()).toEqual(run());
  });
});

describe('the amount', () => {
  it('is the player\'s own points times the conversion', () => {
    expect(drawPayment(ME, HISTORY, 0.1, values(0.85, 0.99))).toEqual({ payment_interaction_id: 'l3', payment_amount: '0.20' });
    expect(drawPayment(ME, HISTORY, '0.1', values(0.85, 0.99)).payment_amount).toBe('0.20');
  });

  it('is never below 0: a negative payoff pays 0.00 (Q13)', () => {
    expect(drawPayment(ME, HISTORY, '0.5', values(0.85, 0.5))).toEqual({ payment_interaction_id: 'l2', payment_amount: '0.00' });
  });

  it('rounds half up to agorot, exactly (Q31)', () => {
    expect(drawPayment(ME, [mine('t', 2, '0.05', { test: true }), mine('l', 1, '0')], '0.1', values(0)).payment_amount).toBe('0.01');
    expect(drawPayment(ME, [mine('t', 2, '2.5', { test: true }), mine('l', 1, '0')], '0.333333', values(0)).payment_amount).toBe('0.83');
  });
});

describe('the interactions it reads', () => {
  it('counts a row listed twice once', () => {
    const twice = [...HISTORY, mine('test', 4, '7.5', { test: true })];
    expect(drawPayment(ME, twice, 1, values(0)).payment_interaction_id).toBe('test');
  });

  it('refuses a history without exactly one test interaction, or without a learning one', () => {
    const learning = HISTORY.filter((row) => row.id !== 'test');
    expect(() => drawPayment(ME, learning, 1, values(0))).toThrow(RangeError);
    expect(() => drawPayment(ME, [...HISTORY, mine('test2', 5, '1', { test: true })], 1, values(0))).toThrow(RangeError);
    expect(() => drawPayment(ME, [mine('t', 1, '1', { test: true })], 1, values(0))).toThrow(RangeError);
  });

  it('refuses a completed interaction with no final payoff', () => {
    expect(() => drawPayment(ME, [{ ...mine('t', 2, '1', { test: true }), final_payoff2: null }, mine('l', 1, '1')], 1, values(0))).toThrow(RangeError);
  });
});
