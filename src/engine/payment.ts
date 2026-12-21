/**
 * The payment draw (rule 11, Q13), made once, in the transaction that completes the participant's
 * last interaction. Ported from calculatePayment (base44/shared/gameLogic.ts:26-41).
 */
import { TEST_DRAW_SHARE } from './constants.js';
import { paymentAmount } from './decimal.js';
import { draw, drawIndex } from './random.js';
import type { InteractionRow, Rng } from './types.js';

/** The interactions columns the draw reads. */
export type PaymentInteraction = Pick<
  InteractionRow,
  | 'id'
  | 'status'
  | 'participant1_id'
  | 'participant2_id'
  | 'participant1_interaction_number'
  | 'participant2_interaction_number'
  | 'participant1_is_test'
  | 'participant2_is_test'
  | 'final_payoff1'
  | 'final_payoff2'
>;

/** The participants columns the draw sets. */
export interface Payment {
  payment_interaction_id: string;
  /** Shekels with two decimals, never below 0: numeric(10, 2). */
  payment_amount: string;
}

interface Own {
  id: string;
  number: number;
  isTest: boolean;
  points: string;
}

/**
 * Rule 11: the test interaction when the draw is below 0.8, otherwise a uniform pick among the
 * completed learning interactions, ordered by the participant's own number (Q32). Amount = the
 * participant's points × conversion, rounded to agorot and floored at 0 (Q13, Q31). Reads the
 * participant's side of each completed interaction; a row listed twice counts once.
 */
export function drawPayment(
  participantId: string,
  interactions: readonly PaymentInteraction[],
  conversion: string | number,
  rng: Rng,
): Payment {
  const byId = new Map<string, Own>();
  for (const row of interactions) {
    if (row.status !== 'completed') continue;
    const own = ownSide(row, participantId);
    if (own !== null) byId.set(own.id, own);
  }
  const mine = [...byId.values()];
  const tests = mine.filter((own) => own.isTest);
  const learning = mine.filter((own) => !own.isTest).sort((a, b) => a.number - b.number);
  const [test] = tests;
  if (test === undefined || tests.length > 1) {
    throw new RangeError(`participant ${participantId} has ${tests.length} completed test interactions, not 1`);
  }
  if (learning.length === 0) throw new RangeError(`participant ${participantId} has no completed learning interaction`);
  const chosen = draw(rng) < TEST_DRAW_SHARE ? test : (learning[drawIndex(rng, learning.length)] ?? test);
  return { payment_interaction_id: chosen.id, payment_amount: paymentAmount(chosen.points, conversion) };
}

function ownSide(row: PaymentInteraction, participantId: string): Own | null {
  const role = row.participant1_id === participantId ? 1 : row.participant2_id === participantId ? 2 : null;
  if (role === null) return null;
  const points = role === 1 ? row.final_payoff1 : row.final_payoff2;
  if (points === null) throw new RangeError(`completed interaction ${row.id} has no final payoff`);
  return {
    id: row.id,
    number: role === 1 ? row.participant1_interaction_number : row.participant2_interaction_number,
    isTest: role === 1 ? row.participant1_is_test : row.participant2_is_test,
    points,
  };
}
