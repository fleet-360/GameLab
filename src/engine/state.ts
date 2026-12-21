/** The interaction state the engine reads and writes, and the events it records. */
import type { EventMetadata, EventRow, EventType, InteractionRow, Role } from './types.js';

/**
 * The columns the engine owns: every interactions column except the generated ones (pair_id,
 * interaction_number, is_test) and updated_at, which the database sets. A row read from the
 * database has these and more; the reducer passes the others through unchanged.
 */
export type InteractionState = Omit<InteractionRow, 'pair_id' | 'interaction_number' | 'is_test' | 'updated_at'>;

/** The columns a transition can change: what stage 4's UPDATE writes. */
export const MUTABLE_COLUMNS = [
  'status',
  'phase',
  'end_reason',
  'first_mover',
  'current_turn',
  'initial_action1_index',
  'initial_action2_index',
  'current_action1_index',
  'current_action2_index',
  'final_action1_index',
  'final_action2_index',
  'final_payoff1',
  'final_payoff2',
  'change_count',
  'p1_opened_at',
  'p1_seen_at',
  'p1_deadline',
  'p1_initial_chance',
  'p1_last_seen_at',
  'p2_opened_at',
  'p2_seen_at',
  'p2_deadline',
  'p2_initial_chance',
  'p2_last_seen_at',
  'version',
  'event_seq',
  'ended_at',
] as const satisfies ReadonlyArray<keyof InteractionState>;

/** Each role's columns, so code can be written once for both players. */
export const SIDE = {
  1: {
    participant: 'participant1_id',
    number: 'participant1_interaction_number',
    isTest: 'participant1_is_test',
    initial: 'initial_action1_index',
    current: 'current_action1_index',
    final: 'final_action1_index',
    payoff: 'final_payoff1',
    opened: 'p1_opened_at',
    seen: 'p1_seen_at',
    deadline: 'p1_deadline',
    chance: 'p1_initial_chance',
    lastSeen: 'p1_last_seen_at',
  },
  2: {
    participant: 'participant2_id',
    number: 'participant2_interaction_number',
    isTest: 'participant2_is_test',
    initial: 'initial_action2_index',
    current: 'current_action2_index',
    final: 'final_action2_index',
    payoff: 'final_payoff2',
    opened: 'p2_opened_at',
    seen: 'p2_seen_at',
    deadline: 'p2_deadline',
    chance: 'p2_initial_chance',
    lastSeen: 'p2_last_seen_at',
  },
} as const satisfies Record<Role, Record<string, keyof InteractionState>>;

export function otherRole(role: Role): Role {
  return role === 1 ? 2 : 1;
}

/** The three event types that record a missed deadline: exactly the ones with is_timeout (rule 5). */
export const TIMEOUT_EVENTS: ReadonlySet<EventType> = new Set(['timeout', 'timeout_second_chance', 'timeout_excluded']);

export interface NewEvent {
  type: EventType;
  /** The acting or affected player; null for start, phase and end. */
  role: Role | null;
  actionIndex?: number | null;
  seenAt?: Date | null;
  decisionMs?: number | null;
  /** When it happened, in ms. */
  at: number;
  metadata?: EventMetadata;
}

/** Builds the next event of the interaction and advances its event_seq. */
export function recordEvent(state: InteractionState, event: NewEvent, now: number): EventRow {
  state.event_seq += 1;
  return {
    experiment_id: state.experiment_id,
    interaction_id: state.id,
    participant_id: event.role === null ? null : state[SIDE[event.role].participant],
    event_type: event.type,
    action_index: event.actionIndex ?? null,
    is_timeout: TIMEOUT_EVENTS.has(event.type),
    seen_at: event.seenAt ?? null,
    decision_ms: event.decisionMs ?? null,
    sequence: state.event_seq,
    occurred_at: new Date(event.at),
    recorded_at: new Date(now),
    metadata: event.metadata ?? {},
  };
}
