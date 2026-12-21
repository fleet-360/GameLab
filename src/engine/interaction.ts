/**
 * The interaction reducer: every change to an interaction after the match, T2-T13 in the port map
 * ("Interaction state machine"). Ported from base44/shared/roundLogic.ts. Pure: the caller passes
 * the row as read under its lock, the transaction's now, a random source and the game, and gets
 * back the row to write, the events to insert and, when the interaction ended, what happens to each
 * player.
 *
 * Time limits (Q25): a limit passes only once it is exceeded. An action at exactly its deadline
 * counts; from 1 ms later the timeout applies first and the action is refused. A clock-driven
 * transition takes effect at the moment its limit passed, whichever request applies it.
 */
import { SILENCE_LIMIT_MS, UNSEEN_LIMIT_MS } from './constants.js';
import { decimalText } from './decimal.js';
import { isValidAction, payoffOf } from './game.js';
import { draw } from './random.js';
import { type InteractionState, type NewEvent, otherRole, recordEvent, SIDE } from './state.js';
import type { DropReason, EventRow, GameRules, Rng, Role } from './types.js';

export type InteractionInput =
  /**
   * Rule 4: the initial choice, once. chance is the one the client acted on: 2 when its view showed
   * myDecision.secondChance, otherwise 1.
   */
  | { type: 'initial'; role: Role; actionIndex: number; chance: 1 | 2 }
  /** Rule 1: the turn holder changes their action; version is the state the client acted on. */
  | { type: 'change'; role: Role; actionIndex: number; version: number }
  /** Rule 1: the turn holder keeps their action. */
  | { type: 'keep'; role: Role; version: number }
  /** Rule 3: a response is about to show this player their pending decision; stamps seen_at once. */
  | { type: 'seen'; role: Role }
  /** Rule 7: a state or action call from this player. */
  | { type: 'heartbeat'; role: Role }
  /** Applies due deadlines and dropouts only. */
  | { type: 'clock' };

/** Why an action was refused. It writes no event of its own (rule 4). */
export type ActionError =
  | 'ended'
  | 'initial_already_chosen'
  | 'not_your_turn'
  | 'stale_version'
  | 'stale_chance'
  | 'not_seen'
  | 'invalid_action';

/** The HTTP status of each refusal: 400 for a malformed action, 409 for one the state no longer allows. */
export const ACTION_ERROR_STATUS = {
  ended: 409,
  initial_already_chosen: 409,
  not_your_turn: 409,
  stale_version: 409,
  stale_chance: 409,
  not_seen: 409,
  invalid_action: 400,
} as const satisfies Record<ActionError, 400 | 409>;

/** What an ended interaction means for one player (the port map's end effects). */
export type PlayerOutcome =
  /** Counts toward their quota; last: it was their test interaction, so the payment is drawn now. */
  | { kind: 'completed'; last: boolean }
  /** Cut short by the other player: back to the pool, not counted (rules 6 and 7). */
  | { kind: 'returned' }
  | { kind: 'dropped'; reason: DropReason }
  | { kind: 'excluded'; reason: 'missed_both_chances' };

export interface ReduceResult<S extends InteractionState> {
  /** The row to write: every column of the input, with the engine's columns updated. */
  state: S;
  /** The events to insert, with consecutive sequence numbers. */
  events: EventRow[];
  /** Set when the input was refused. The state and events then hold only the due transitions. */
  error: ActionError | null;
  /** Set when this call ended the interaction. */
  outcomes: Record<Role, PlayerOutcome> | null;
}

/** A time limit of a pending decision (rules 3, 6 and 7). */
export interface Limit {
  role: Role;
  /** unseen: 45 s unseen (turn_not_seen); silent: 40 s without a heartbeat (no_heartbeat); deadline. */
  kind: 'unseen' | 'silent' | 'deadline';
  /** The moment, in ms; it passes once now is later. */
  at: number;
}

interface Output {
  events: EventRow[];
  outcomes: Record<Role, PlayerOutcome> | null;
}

/**
 * Applies one input. Due limits are applied first, earliest first, so a late action meets the state
 * its timing allows, and a heartbeat cannot undo a dropout that was already due.
 */
export function reduce<S extends InteractionState>(
  state: S,
  input: InteractionInput,
  now: Date,
  rng: Rng,
  game: GameRules,
): ReduceResult<S> {
  const s: InteractionState = { ...state };
  const out: Output = { events: [], outcomes: null };
  const t = now.getTime();
  applyDue(s, t, rng, game, out);
  let error: ActionError | null = null;
  switch (input.type) {
    case 'clock':
      break;
    case 'heartbeat':
      if (s.status === 'in_progress') s[SIDE[input.role].lastSeen] = new Date(t);
      break;
    case 'seen':
      markSeen(s, input.role, t);
      break;
    case 'initial':
      error = chooseInitial(s, input, t, rng, game, out);
      break;
    case 'change':
    case 'keep':
      error = decideTurn(s, input, t, game, out);
      break;
  }
  return { state: { ...state, ...s }, events: out.events, error, outcomes: out.outcomes };
}

/** The limits of a player's pending decision; none when nothing is pending for them. */
export function limitsOf(s: InteractionState, role: Role): Limit[] {
  const side = SIDE[role];
  const opened = s[side.opened];
  if (opened === null) return [];
  const seen = s[side.seen];
  if (seen === null) {
    if (s.phase === 'initial' && s[side.chance] === 2) return unseenSecondChance(s, role, opened.getTime());
    // Q1, Q12: a decision nobody showed the player has no deadline; 45 s unseen drops them. A turn
    // keeps only this limit, even for a player who stopped calling while waiting (rule 7).
    return [{ role, kind: 'unseen', at: opened.getTime() + UNSEEN_LIMIT_MS }];
  }
  // Q2: 40 s without a heartbeat, counted from the seen stamp at the earliest, deadline or not.
  const heard = Math.max(seen.getTime(), s[side.lastSeen]?.getTime() ?? Number.NEGATIVE_INFINITY);
  const limits: Limit[] = [{ role, kind: 'silent', at: heard + SILENCE_LIMIT_MS }];
  const deadline = s[side.deadline];
  if (deadline !== null) limits.push({ role, kind: 'deadline', at: deadline.getTime() });
  return limits;
}

/**
 * The limits of a second chance no response has shown yet, opened at `opened` (ms) by the first
 * deadline (T6): 45 s unseen, and the first chance's 40 s silence limit, which keeps counting from
 * the player's last heartbeat (Q27). The first chance was seen at `opened` minus the decision time.
 */
function unseenSecondChance(s: InteractionState, role: Role, opened: number): Limit[] {
  const heard = Math.max(opened - decisionMs(s), s[SIDE[role].lastSeen]?.getTime() ?? Number.NEGATIVE_INFINITY);
  return [
    { role, kind: 'silent', at: heard + SILENCE_LIMIT_MS },
    { role, kind: 'unseen', at: opened + UNSEEN_LIMIT_MS },
  ];
}

/**
 * Same-moment order (Q26): earlier first; at one moment a dropout before a deadline, as in the
 * reference (base44/shared/roundLogic.ts:367-368); then role 1 before role 2; and for one player's
 * unseen second chance, the silence limit before the unseen one, a tie no route can produce.
 */
function compareLimits(a: Limit, b: Limit): number {
  return (
    a.at - b.at ||
    Number(a.kind === 'deadline') - Number(b.kind === 'deadline') ||
    a.role - b.role ||
    Number(a.kind === 'unseen') - Number(b.kind === 'unseen')
  );
}

/** The next limit of an in-progress interaction, passed or not: when it would next change by itself. */
export function nextLimit(s: InteractionState): Limit | null {
  if (s.status !== 'in_progress') return null;
  return [...limitsOf(s, 1), ...limitsOf(s, 2)].sort(compareLimits)[0] ?? null;
}

function applyDue(s: InteractionState, now: number, rng: Rng, game: GameRules, out: Output): void {
  for (let limit = nextLimit(s); limit !== null && limit.at < now; limit = nextLimit(s)) {
    if (limit.kind !== 'deadline') {
      endCancelled(s, limit, now, out); // T12, T13
    } else if (s.phase === 'initial') {
      if (s[SIDE[limit.role].chance] === 1) secondChance(s, limit, now, out); // T6
      else endCancelled(s, limit, now, out); // T7
    } else {
      turnTimeout(s, limit, now, game, out); // T11
    }
  }
}

function decisionMs(s: InteractionState): number {
  return s.decision_seconds * 1000;
}

/** Opens a pending decision for a player (the clock counts once a response shows it). */
function open(s: InteractionState, role: Role, at: number): void {
  const side = SIDE[role];
  s[side.opened] = new Date(at);
  s[side.seen] = null;
  s[side.deadline] = null;
}

function close(s: InteractionState, role: Role): void {
  const side = SIDE[role];
  s[side.opened] = null;
  s[side.seen] = null;
  s[side.deadline] = null;
}

function record(s: InteractionState, out: Output, event: NewEvent, now: number): void {
  out.events.push(recordEvent(s, event, now));
}

/** The decision event fields of a player's pending decision, made at `at` (ms). */
function decided(s: InteractionState, role: Role, at: number): Pick<NewEvent, 'seenAt' | 'decisionMs'> {
  const seen = s[SIDE[role].seen];
  // seen is set: every decision checks it first. A clock that stepped back cannot make it negative.
  return { seenAt: seen, decisionMs: Math.max(0, at - (seen?.getTime() ?? at)) };
}

/** The fields of a timeout: the full decision time, from the decision's seen stamp. */
function timedOut(s: InteractionState, role: Role): Pick<NewEvent, 'seenAt' | 'decisionMs'> {
  return { seenAt: s[SIDE[role].seen], decisionMs: decisionMs(s) };
}

/** T2: the first response that shows a player their pending decision starts its clock (rule 3). */
function markSeen(s: InteractionState, role: Role, now: number): void {
  const side = SIDE[role];
  if (s.status !== 'in_progress' || s[side.opened] === null || s[side.seen] !== null) return;
  s[side.seen] = new Date(now);
  s[side.deadline] = new Date(now + decisionMs(s));
  s.version += 1;
}

/** T3, T4, T5: an initial choice. */
function chooseInitial(
  s: InteractionState,
  input: Extract<InteractionInput, { type: 'initial' }>,
  now: number,
  rng: Rng,
  game: GameRules,
  out: Output,
): ActionError | null {
  const { role, actionIndex } = input;
  const side = SIDE[role];
  if (s.status !== 'in_progress') return 'ended';
  // Rule 4: any repeat, before the turn phase or after it, whatever it sends.
  if (s.phase !== 'initial' || s[side.initial] !== null) return 'initial_already_chosen';
  // A click made on the first chance never becomes the second chance's choice, even when the
  // player's own poll has already opened and shown the second chance (rule 6).
  if (input.chance !== s[side.chance]) return 'stale_chance';
  if (s[side.seen] === null) return 'not_seen';
  if (!isValidAction(game, role, actionIndex)) return 'invalid_action';

  record(s, out, {
    type: 'initial_choice',
    role,
    actionIndex,
    ...decided(s, role, now),
    at: now,
    metadata: { phase: 'initial', chance: s[side.chance] },
  }, now);
  s[side.initial] = actionIndex;
  s[side.current] = actionIndex;
  close(s, role);
  s.version += 1;

  if (s[SIDE[otherRole(role)].initial] === null) return null; // T3
  if (s.mode === 'single') {
    complete(s, now, now, game, out); // T4
    return null;
  }
  // T5: both actions are revealed and the first mover is drawn (rule 1).
  const value = draw(rng);
  const firstMover: Role = value < 0.5 ? 1 : 2;
  s.phase = 'turn';
  s.first_mover = firstMover;
  s.current_turn = firstMover;
  open(s, firstMover, now);
  record(s, out, {
    type: 'phase',
    role: null,
    at: now,
    metadata: { phase: 'turn', first_mover: firstMover, current_turn: firstMover, draw: value },
  }, now);
  return null;
}

/** T8, T9, T10: the turn holder keeps or changes. A change to the current action is a keep. */
function decideTurn(
  s: InteractionState,
  input: Extract<InteractionInput, { type: 'change' | 'keep' }>,
  now: number,
  game: GameRules,
  out: Output,
): ActionError | null {
  const { role } = input;
  const side = SIDE[role];
  if (s.status !== 'in_progress') return 'ended';
  if (s.phase !== 'turn' || s.current_turn !== role) return 'not_your_turn';
  if (input.version !== s.version) return 'stale_version';
  if (s[side.seen] === null) return 'not_seen';
  const current = s[side.current];
  if (input.type === 'change' && !isValidAction(game, role, input.actionIndex)) return 'invalid_action';

  if (input.type === 'keep' || input.actionIndex === current) {
    record(s, out, { type: 'keep', role, actionIndex: current, ...decided(s, role, now), at: now, metadata: { phase: 'turn' } }, now);
    passOrComplete(s, role, now, now, game, out);
  } else {
    // T10: after a change the other player always gets the turn (rule 1).
    record(s, out, {
      type: 'change',
      role,
      actionIndex: input.actionIndex,
      ...decided(s, role, now),
      at: now,
      metadata: { phase: 'turn', ...(current === null ? {} : { previous: current }) },
    }, now);
    s[side.current] = input.actionIndex;
    s.change_count += 1;
    passTurn(s, role, now, now, out);
  }
  s.version += 1;
  return null;
}

/**
 * Rule 1: whether a keep (or a turn timeout) by this player passes the turn rather than ending the
 * interaction. Before any change, the first mover's keep gives the other player a chance (T8); any
 * other keep ends it (T9). The view tells the turn holder which (PlayerView.afterKeep).
 */
export function keepPassesTurn(s: Pick<InteractionState, 'change_count' | 'first_mover'>, role: Role): boolean {
  return s.change_count === 0 && role === s.first_mover;
}

/** After a keep or a turn timeout (rule 1): passes the turn or ends the interaction (keepPassesTurn). */
function passOrComplete(s: InteractionState, role: Role, at: number, now: number, game: GameRules, out: Output): void {
  if (keepPassesTurn(s, role)) passTurn(s, role, at, now, out);
  else complete(s, at, now, game, out);
}

function passTurn(s: InteractionState, role: Role, at: number, now: number, out: Output): void {
  const next = otherRole(role);
  close(s, role);
  s.current_turn = next;
  open(s, next, at);
  record(s, out, { type: 'phase', role: null, at, metadata: { phase: 'turn', current_turn: next } }, now);
}

/** Ends the interaction as completed at `at`, with both current actions as the result. */
function complete(s: InteractionState, at: number, now: number, game: GameRules, out: Output): void {
  const a1 = s.current_action1_index;
  const a2 = s.current_action2_index;
  if (a1 === null || a2 === null) throw new Error('an interaction completes only once both players have chosen');
  const cell = payoffOf(game, a1, a2);
  s.final_action1_index = a1;
  s.final_action2_index = a2;
  s.final_payoff1 = decimalText(cell.p1);
  s.final_payoff2 = decimalText(cell.p2);
  s.status = 'completed';
  s.phase = 'completed';
  s.ended_at = new Date(at);
  close(s, 1);
  close(s, 2);
  record(s, out, { type: 'end', role: null, at }, now);
  out.outcomes = {
    1: { kind: 'completed', last: s.participant1_is_test },
    2: { kind: 'completed', last: s.participant2_is_test },
  };
}

/** T11: the turn holder's deadline passed. Their action stays, recorded as a timeout (rule 5). */
function turnTimeout(s: InteractionState, limit: Limit, now: number, game: GameRules, out: Output): void {
  const { role, at } = limit;
  record(s, out, {
    type: 'timeout',
    role,
    actionIndex: s[SIDE[role].current],
    ...timedOut(s, role),
    at,
    metadata: { phase: 'turn' },
  }, now);
  passOrComplete(s, role, at, now, game, out);
  s.version += 1;
}

/** T6: the first initial deadline passed: a fresh decision for that player alone (rule 6). */
function secondChance(s: InteractionState, limit: Limit, now: number, out: Output): void {
  const { role, at } = limit;
  record(s, out, {
    type: 'timeout_second_chance',
    role,
    ...timedOut(s, role),
    at,
    metadata: { phase: 'initial', chance: 1 },
  }, now);
  s[SIDE[role].chance] = 2;
  open(s, role, at);
  s.version += 1;
}

/** The earliest of the limits that have passed by now, if any. */
function earliestPassed(limits: Limit[], now: number): Limit | undefined {
  return limits.filter((limit) => limit.at < now).sort(compareLimits)[0];
}

/**
 * T7, T12, T13: the interaction ends incomplete at the first limit's moment, for its reason. The
 * other player's limits that have also passed by now apply as they would have in play (Q20, Q27):
 * their earliest passed limit first. A dropout limit drops them and a second deadline excludes
 * them. A first deadline is recorded and opens nothing, but the second chance it would have opened
 * is one no response ever showed, so its limits apply too: once the 40 s silence limit or 45 s
 * unseen has passed, whichever comes first, they are dropped (Q12, Q27). Anyone else goes back to
 * the pool.
 */
function endCancelled(s: InteractionState, first: Limit, now: number, out: Output): void {
  const outcomes: Record<Role, PlayerOutcome> = { 1: { kind: 'returned' }, 2: { kind: 'returned' } };
  outcomes[first.role] = applyEnding(s, first, now, out);
  const other = otherRole(first.role);
  const passed = earliestPassed(limitsOf(s, other), now);
  if (passed !== undefined) {
    outcomes[other] = applyEnding(s, passed, now, out);
    const unseen = outcomes[other].kind === 'returned' ? earliestPassed(unseenSecondChance(s, other, passed.at), now) : undefined;
    if (unseen !== undefined) outcomes[other] = applyEnding(s, unseen, now, out);
  }

  s.status = 'incomplete';
  s.phase = 'cancelled';
  s.end_reason = first.kind === 'unseen' ? 'turn_not_seen' : first.kind === 'silent' ? 'no_heartbeat' : 'missed_both_chances';
  s.ended_at = new Date(first.at);
  close(s, 1);
  close(s, 2);
  s.version += 1;
  out.outcomes = outcomes;
}

/** Records one passed limit of an ending interaction and says what it means for its player. */
function applyEnding(s: InteractionState, limit: Limit, now: number, out: Output): PlayerOutcome {
  const { role, at } = limit;
  const phase = s.phase === 'turn' ? 'turn' : 'initial';
  if (limit.kind !== 'deadline') {
    const reason: DropReason = limit.kind === 'unseen' ? 'turn_not_seen' : 'no_heartbeat';
    record(s, out, { type: 'disconnect', role, at, metadata: { phase, reason } }, now);
    return { kind: 'dropped', reason };
  }
  // Only initial deadlines get here: a turn deadline is a timeout (T11), never an ending of its own.
  const chance = s[SIDE[role].chance];
  record(s, out, {
    type: chance === 2 ? 'timeout_excluded' : 'timeout_second_chance',
    role,
    ...timedOut(s, role),
    at,
    metadata: { phase, chance },
  }, now);
  return chance === 2 ? { kind: 'excluded', reason: 'missed_both_chances' } : { kind: 'returned' };
}
