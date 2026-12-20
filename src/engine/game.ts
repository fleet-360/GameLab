/** Payoffs of an approved game: lookups, the table each player sees, and the maximum payouts. */
import { formatHundredths, paymentHundredths, sumDecimals } from './decimal.js';
import type { GameRules, PayoffRow, Role } from './types.js';

/** A player's action labels. */
export function actionsOf(game: GameRules, role: Role): readonly string[] {
  return role === 1 ? game.actions1 : game.actions2;
}

/** Whether index names one of the player's actions. */
export function isValidAction(game: GameRules, role: Role, index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < actionsOf(game, role).length;
}

/**
 * The payoff cell of an action pair. Approved games have one cell per pair (game validation), so a
 * missing cell is a broken game and throws, where the reference paid 0 to both
 * (base44/shared/gameLogic.ts:13-17).
 */
export function payoffOf(game: GameRules, action1: number, action2: number): PayoffRow {
  const cell = game.payoffs.find((row) => row.a1 === action1 && row.a2 === action2);
  if (cell === undefined) throw new RangeError(`the game has no payoff for actions ${action1} and ${action2}`);
  return cell;
}

/** One row of the payoff table as a player sees it. */
export interface PayoffTableRow {
  myAction: number;
  myLabel: string;
  otherAction: number;
  otherLabel: string;
  myPoints: number;
  otherPoints: number;
}

/**
 * The payoff table from one player's point of view: every action pair, ordered by the player's
 * own action and then the other player's, with "my" and "other" in place of 1 and 2.
 */
export function payoffTable(game: GameRules, role: Role): PayoffTableRow[] {
  const mine = actionsOf(game, role);
  const other = actionsOf(game, role === 1 ? 2 : 1);
  return mine.flatMap((myLabel, myAction) =>
    other.map((otherLabel, otherAction) => {
      const cell = role === 1 ? payoffOf(game, myAction, otherAction) : payoffOf(game, otherAction, myAction);
      return {
        myAction,
        myLabel,
        otherAction,
        otherLabel,
        myPoints: role === 1 ? cell.p1 : cell.p2,
        otherPoints: role === 1 ? cell.p2 : cell.p1,
      };
    }),
  );
}

/** The most one interaction can pay, in shekels with two decimals. */
export interface MaxPayout {
  player1: string;
  player2: string;
  /**
   * The highest max(0, p1) + max(0, p2) of one row × conversion, rounded once to agorot. It can
   * differ by 0.01 from that row's two payments added together, which are rounded separately.
   */
  pair: string;
}

/**
 * Maximum payouts for the payoff editor. Per player: the highest payoff × conversion. Per pair:
 * the highest p1 + p2 in one row × conversion, as the reference computes it
 * (src/components/lab/PayoffTable.jsx:6), not the sum of the two players' maxima. A payment is
 * never negative (Q13), so a negative payoff counts as 0, in a player's maximum and in a row's
 * sum alike (Q29); for games without negative payoffs this is exactly the reference's figure.
 * Each amount is rounded once to agorot, as a payment is (rule 11, Q31).
 */
export function maxPayout(game: GameRules, conversion: string | number): MaxPayout {
  const paid = (points: number): string => (points > 0 ? String(points) : '0');
  let player1 = 0n;
  let player2 = 0n;
  let pair = 0n;
  for (const row of game.payoffs) {
    const one = paymentHundredths(paid(row.p1), conversion);
    const two = paymentHundredths(paid(row.p2), conversion);
    const both = paymentHundredths(sumDecimals([paid(row.p1), paid(row.p2)]), conversion);
    if (one > player1) player1 = one;
    if (two > player2) player2 = two;
    if (both > pair) pair = both;
  }
  return { player1: formatHundredths(player1), player2: formatHundredths(player2), pair: formatHundredths(pair) };
}
