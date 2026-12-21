/**
 * What one participant may see of their interaction: built for every state and action response,
 * after the response's seen stamp. Ported from stateFor (base44/shared/roundLogic.ts:482-523).
 * Never the other player's action before both have chosen (rule 1); from the reveal on, both
 * actions and both players' current points (Q19). No participant ids, no game answers.
 */
import { actionsOf, payoffOf, payoffTable, type PayoffTableRow } from './game.js';
import { keepPassesTurn } from './interaction.js';
import { type InteractionState, otherRole, SIDE } from './state.js';
import type { EndReason, GameRules, InteractionStatus, Mode, Phase, Role } from './types.js';

/** A player as the viewer sees them. */
export type Whose = 'me' | 'other';

export interface PendingDecisionView {
  phase: 'initial' | 'turn';
  /** An initial decision on its second chance (rule 6). */
  secondChance: boolean;
  /** seen_at + decision time; null until a response has shown the decision (rule 3). */
  deadline: string | null;
}

export interface PlayerView {
  interactionId: string;
  role: Role;
  mode: Mode;
  status: InteractionStatus;
  phase: Phase;
  /** Why an incomplete interaction ended: the notice for the remaining player comes from it (Q17). */
  endReason: EndReason | null;
  /** Sent back with change and keep, which a newer state refuses (port map, "Stale-action protection"). */
  version: number;
  /** The server's clock when the view was built: countdowns run against it, not the browser's (rule 13). */
  serverNow: string;
  decisionSeconds: number;
  /** The viewer's own interaction number and test flag (rule 8). */
  interactionNumber: number;
  isTest: boolean;
  /** Action labels: the viewer's own and the other player's. */
  actions: { mine: readonly string[]; other: readonly string[] };
  /**
   * The full payoff table from the viewer's point of view, always (spec section 8). games.show_table
   * only adds it to the instructions page (spec section 3).
   */
  payoffTable: PayoffTableRow[];
  myAction: number | null;
  /** Both players have chosen: the other's action and both players' points are shown from now on. */
  revealed: boolean;
  otherAction: number | null;
  /** Both players' current points (Q19); the final points once completed. */
  points: { mine: number; other: number } | null;
  firstMover: Whose | null;
  /** Whose turn it is, in the turn phase (rule 13). */
  turn: Whose | null;
  /**
   * In the turn phase, what a keep (or a timeout) by the turn holder leads to (rule 1): 'pass' gives
   * the other player a chance, 'end' ends the interaction. After a change the turn always passes.
   * The screens say so under the buttons and in the waiting bar.
   */
  afterKeep: 'pass' | 'end' | null;
  /** A completed reactive interaction: whose keep or turn timeout ended it. Null otherwise. */
  endedBy: Whose | null;
  changeCount: number;
  /** The viewer's own pending decision. */
  myDecision: PendingDecisionView | null;
  /** The countdown to show: the viewer's own deadline, or while they wait, the other player's (Q16). */
  countdown: { whose: Whose; deadline: string } | null;
}

export function playerView(s: InteractionState, role: Role, game: GameRules, now: Date): PlayerView {
  const mine = SIDE[role];
  const theirs = SIDE[otherRole(role)];
  const whose = (r: Role | null): Whose | null => (r === null ? null : r === role ? 'me' : 'other');
  const inProgress = s.status === 'in_progress';
  const myAction = s[mine.current];
  const revealed = myAction !== null && s[theirs.current] !== null;
  const opened = inProgress && s[mine.opened] !== null;
  const myDeadline = s[mine.deadline];
  return {
    interactionId: s.id,
    role,
    mode: s.mode,
    status: s.status,
    phase: s.phase,
    endReason: s.end_reason,
    version: s.version,
    serverNow: now.toISOString(),
    decisionSeconds: s.decision_seconds,
    interactionNumber: s[mine.number],
    isTest: s[mine.isTest],
    actions: { mine: actionsOf(game, role), other: actionsOf(game, otherRole(role)) },
    payoffTable: payoffTable(game, role),
    myAction,
    revealed,
    otherAction: revealed ? s[theirs.current] : null,
    points: revealed ? pointsOf(s, role, game) : null,
    firstMover: whose(s.first_mover),
    turn: inProgress && s.phase === 'turn' ? whose(s.current_turn) : null,
    afterKeep: inProgress && s.phase === 'turn' && s.current_turn !== null ? (keepPassesTurn(s, s.current_turn) ? 'pass' : 'end') : null,
    // complete() leaves current_turn on the player whose keep or timeout ended the turn phase.
    endedBy: s.status === 'completed' && s.mode === 'reactive' ? whose(s.current_turn) : null,
    changeCount: s.change_count,
    myDecision: opened
      ? {
          phase: s.phase === 'turn' ? 'turn' : 'initial',
          secondChance: s.phase === 'initial' && s[mine.chance] === 2,
          deadline: myDeadline?.toISOString() ?? null,
        }
      : null,
    countdown: countdownOf(s, role),
  };
}

/** Both players' points for the current actions, or the recorded final points. */
function pointsOf(s: InteractionState, role: Role, game: GameRules): { mine: number; other: number } {
  let p1: number;
  let p2: number;
  if (s.final_payoff1 !== null && s.final_payoff2 !== null) {
    p1 = Number(s.final_payoff1);
    p2 = Number(s.final_payoff2);
  } else {
    ({ p1, p2 } = payoffOf(game, s.current_action1_index ?? -1, s.current_action2_index ?? -1));
  }
  return role === 1 ? { mine: p1, other: p2 } : { mine: p2, other: p1 };
}

/**
 * Rule 13, Q16: the viewer's own deadline while their decision is pending; while they wait, the
 * other player's deadline once a response has shown it to them; nothing before that or once ended.
 */
function countdownOf(s: InteractionState, role: Role): PlayerView['countdown'] {
  if (s.status !== 'in_progress') return null;
  const mine = SIDE[role];
  if (s[mine.opened] !== null) {
    const deadline = s[mine.deadline];
    return deadline === null ? null : { whose: 'me', deadline: deadline.toISOString() };
  }
  const deadline = s[SIDE[otherRole(role)].deadline];
  return deadline === null ? null : { whose: 'other', deadline: deadline.toISOString() };
}
