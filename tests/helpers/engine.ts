// Fixtures for the engine tests: times, random sources, games and row ids.
import type { ViewGame } from '../../src/engine/index.js';
import type { Rng } from '../../src/engine/types.js';

/** The tests' time origin: the moment the interaction starts. */
export const T0 = Date.parse('2026-03-01T10:00:00.000Z');

/** T0 + ms. */
export function at(ms: number): Date {
  return new Date(T0 + ms);
}

/** Seconds in ms. */
export function sec(seconds: number): number {
  return seconds * 1000;
}

/** A seeded uniform source in [0, 1) (mulberry32), so random tests repeat exactly. */
export function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A source that returns these values in order and fails the test when asked for more. */
export function values(...list: number[]): Rng {
  let next = 0;
  return () => {
    const value = list[next++];
    if (value === undefined) throw new Error('the test gave the random source no more values');
    return value;
  };
}

/** A source the code under test must not call. */
export const noRandom: Rng = () => {
  throw new Error('unexpected random draw');
};

/** A prisoner's dilemma. */
export const PD: ViewGame = {
  actions1: ['שיתוף', 'בגידה'],
  actions2: ['שיתוף', 'בגידה'],
  payoffs: [
    { a1: 0, a2: 0, p1: 3, p2: 3 },
    { a1: 0, a2: 1, p1: 0, p2: 5 },
    { a1: 1, a2: 0, p1: 5, p2: 0 },
    { a1: 1, a2: 1, p1: 1, p2: 1 },
  ],
  show_table: true,
};

/** 3 actions for role 1 and 4 for role 2, every cell different on each side: p1 = 10a1 + a2, p2 = -(a1 + 10a2). */
export const ASYMMETRIC: ViewGame = {
  actions1: ['למעלה', 'באמצע', 'למטה'],
  actions2: ['צפון', 'דרום', 'מזרח', 'מערב'],
  payoffs: [0, 1, 2].flatMap((a1) => [0, 1, 2, 3].map((a2) => ({ a1, a2, p1: 10 * a1 + a2, p2: -(a1 + 10 * a2) }))),
  show_table: true,
};

export const IDS = {
  interaction: '00000000-0000-4000-8000-000000000001',
  experiment: '00000000-0000-4000-8000-000000000002',
  p1: '00000000-0000-4000-8000-000000000011',
  p2: '00000000-0000-4000-8000-000000000012',
} as const;
