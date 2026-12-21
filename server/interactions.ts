/**
 * Writes the engine's interaction and event rows (src/engine/state.ts) to the database. Matching
 * inserts an interaction and its start event in stage 3; stage 4 adds the updates of live play.
 * An event is written only inside the transaction of the state change it records (CLAUDE.md).
 */
import type { EventRow, InteractionState } from '../src/engine/index.js';
import type { SqlParam, Tx } from './db/index.js';

// Every column the engine fills; the records make TypeScript refuse a missing or unknown one.
const INTERACTION_FIELDS = {
  id: true,
  experiment_id: true,
  participant1_id: true,
  participant2_id: true,
  participant1_interaction_number: true,
  participant1_is_test: true,
  participant2_interaction_number: true,
  participant2_is_test: true,
  mode: true,
  decision_seconds: true,
  status: true,
  phase: true,
  end_reason: true,
  first_mover: true,
  current_turn: true,
  initial_action1_index: true,
  initial_action2_index: true,
  current_action1_index: true,
  current_action2_index: true,
  final_action1_index: true,
  final_action2_index: true,
  final_payoff1: true,
  final_payoff2: true,
  change_count: true,
  p1_opened_at: true,
  p1_seen_at: true,
  p1_deadline: true,
  p1_initial_chance: true,
  p1_last_seen_at: true,
  p2_opened_at: true,
  p2_seen_at: true,
  p2_deadline: true,
  p2_initial_chance: true,
  p2_last_seen_at: true,
  version: true,
  event_seq: true,
  started_at: true,
  ended_at: true,
} as const satisfies Record<keyof InteractionState, true>;

const EVENT_FIELDS = {
  experiment_id: true,
  interaction_id: true,
  participant_id: true,
  event_type: true,
  action_index: true,
  is_timeout: true,
  seen_at: true,
  decision_ms: true,
  sequence: true,
  occurred_at: true,
  recorded_at: true,
  metadata: true,
} as const satisfies Record<keyof EventRow, true>;

/** The interactions columns the engine fills: all but the generated ones and updated_at. */
export const INTERACTION_COLUMNS = Object.keys(INTERACTION_FIELDS) as Array<keyof InteractionState>;
/** The events columns the engine fills: all but id. */
export const EVENT_COLUMNS = Object.keys(EVENT_FIELDS) as Array<keyof EventRow>;

/** Parameters are scalars (CLAUDE.md): an object or array goes as JSON text, cast to jsonb in the SQL. */
function toParams(row: object, columns: readonly string[]): SqlParam[] {
  return columns.map((column) => {
    const value = (row as Record<string, unknown>)[column];
    if (value === null || value instanceof Date || ['string', 'number', 'boolean'].includes(typeof value)) {
      return value as SqlParam;
    }
    return JSON.stringify(value);
  });
}

export async function insertInteraction(tx: Tx, state: InteractionState): Promise<void> {
  const placeholders = INTERACTION_COLUMNS.map((_, index) => `$${index + 1}`).join(', ');
  await tx.query(
    `INSERT INTO interactions (${INTERACTION_COLUMNS.join(', ')}) VALUES (${placeholders})`,
    toParams(state, INTERACTION_COLUMNS),
  );
}

export async function insertEvents(tx: Tx, events: readonly EventRow[]): Promise<void> {
  const placeholders = EVENT_COLUMNS.map((column, index) => `$${index + 1}${column === 'metadata' ? '::jsonb' : ''}`).join(', ');
  for (const event of events) {
    await tx.query(`INSERT INTO events (${EVENT_COLUMNS.join(', ')}) VALUES (${placeholders})`, toParams(event, EVENT_COLUMNS));
  }
}
