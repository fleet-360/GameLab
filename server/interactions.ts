/**
 * Writes the engine's interaction and event rows (src/engine/state.ts) to the database. Matching
 * inserts an interaction and its start event (stage 3). Every change after that goes through
 * changeInteraction, the one transactional function of live play: the state route, the action
 * route and the sweep all call it (docs/port-map.md, "The one transactional function"). An event
 * is written only inside the transaction of the state change it records (CLAUDE.md).
 */
import {
  drawPayment,
  MUTABLE_COLUMNS,
  playerView,
  reduce,
  type ActionError,
  type EventRow,
  type InteractionInput,
  type InteractionState,
  type PaymentInteraction,
  type PlayerOutcome,
  type Rng,
  type Role,
  type ViewGame,
} from '../src/engine/index.js';
import type { ActionBody, GameReply } from '../src/lib/api-types.js';
import { readNow, type Db, type Queryable, type SqlParam, type Tx } from './db/index.js';
import { readProgress } from './participants.js';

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

/** What changes an interaction: the sweep's clock, or a participant's state or action call. */
export type ChangeInput =
  | { kind: 'clock' }
  | { kind: 'state'; participantId: string }
  | { kind: 'action'; participantId: string; action: ActionBody };

export interface ChangeResult {
  /** The interaction as this call left it. */
  state: InteractionState;
  /** The events this call wrote. */
  events: EventRow[];
  /** A refused action, which wrote nothing of its own; null otherwise. */
  error: ActionError | null;
  /** Set when this call ended the interaction. */
  outcomes: Record<Role, PlayerOutcome> | null;
  /** A state or action call's reply: the caller's own progress and view. Null for the clock. */
  reply: GameReply | null;
}

/** What play reads of the experiment: its game and conversion rate, both frozen once anyone joined (Q6). */
interface PlayGame extends ViewGame {
  conversion: string;
}

async function readPlayGame(q: Queryable, experimentId: string): Promise<PlayGame> {
  const { rows } = await q.query<PlayGame>(
    `SELECT g.actions1, g.actions2, g.payoffs, g.show_table, x.conversion
       FROM experiments x JOIN games g ON g.id = x.game_id
      WHERE x.id = $1`,
    [experimentId],
  );
  const game = rows[0];
  if (!game) throw new Error(`changeInteraction: experiment ${experimentId} was not found`);
  return game;
}

async function lockInteraction(tx: Tx, id: string): Promise<InteractionState | null> {
  const { rows } = await tx.query<InteractionState>(
    `SELECT ${INTERACTION_COLUMNS.join(', ')} FROM interactions WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return rows[0] ?? null;
}

function sameValue(a: unknown, b: unknown): boolean {
  return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
}

/** Writes the columns this call changed; a call that changed nothing writes nothing. */
async function updateInteraction(tx: Tx, before: InteractionState, after: InteractionState): Promise<void> {
  const changed = MUTABLE_COLUMNS.filter((column) => !sameValue(before[column], after[column]));
  if (changed.length === 0) return;
  const sets = changed.map((column, index) => `${column} = $${index + 2}`).join(', ');
  await tx.query(`UPDATE interactions SET ${sets} WHERE id = $1`, [after.id, ...toParams(after, changed)]);
}

function roleOf(state: InteractionState, participantId: string): Role {
  if (state.participant1_id === participantId) return 1;
  if (state.participant2_id === participantId) return 2;
  throw new Error(`changeInteraction: participant ${participantId} does not play interaction ${state.id}`);
}

function actionInput(action: ActionBody, role: Role): InteractionInput {
  switch (action.kind) {
    case 'initial':
      return { type: 'initial', role, actionIndex: action.actionIndex, chance: action.chance };
    case 'change':
      return { type: 'change', role, actionIndex: action.actionIndex, version: action.version };
    case 'keep':
      return { type: 'keep', role, version: action.version };
  }
}

/**
 * The engine inputs of one call (port map, "The reducer"): a state call is a heartbeat, then the
 * seen stamp of what the reply shows; an action call puts the action between them, so even a
 * refused action's reply shows the current decision with its deadline.
 */
function inputsOf(input: ChangeInput, role: Role | null): InteractionInput[] {
  if (input.kind === 'clock' || role === null) return [{ type: 'clock' }];
  const heartbeat: InteractionInput = { type: 'heartbeat', role };
  const seen: InteractionInput = { type: 'seen', role };
  return input.kind === 'state' ? [heartbeat, seen] : [heartbeat, actionInput(input.action, role), seen];
}

/** The participant's completed interactions, this one included once it is written: what the payment draw reads. */
async function readCompleted(tx: Tx, experimentId: string, participantId: string): Promise<PaymentInteraction[]> {
  const { rows } = await tx.query<PaymentInteraction>(
    `SELECT id, status, participant1_id, participant2_id, participant1_interaction_number, participant2_interaction_number,
            participant1_is_test, participant2_is_test, final_payoff1, final_payoff2
       FROM interactions
      WHERE experiment_id = $1 AND status = 'completed' AND (participant1_id = $2 OR participant2_id = $2)`,
    [experimentId, participantId],
  );
  return rows;
}

/**
 * What an ended interaction does to its players (port map, "Interaction state machine"), in the
 * transaction that ended it and after the caller's heartbeat. A completed interaction counts for
 * both; their test interaction makes a player done, with the payment drawn once, here (rule 11,
 * Q13, Q31, Q32). A player cut short by the other goes back to the pool uncounted (rules 6 and 7).
 * Dropped and excluded players get their status and reason. A player sent back to the pool loses
 * the heartbeat, so nobody is matched from the result screen (Q21). Each update requires the
 * player to be playing this interaction, so a broken invariant fails the whole transaction.
 */
async function applyOutcomes(
  tx: Tx,
  state: InteractionState,
  outcomes: Record<Role, PlayerOutcome>,
  game: PlayGame,
  rng: Rng,
): Promise<void> {
  for (const role of [1, 2] as const) {
    const id = role === 1 ? state.participant1_id : state.participant2_id;
    const before = (role === 1 ? state.participant1_interaction_number : state.participant2_interaction_number) - 1;
    const outcome = outcomes[role];
    const playing = `WHERE id = $1 AND status = 'playing' AND last_interaction_id = $2`;
    let updated: number;
    if (outcome.kind === 'completed' && outcome.last) {
      const payment = drawPayment(id, await readCompleted(tx, state.experiment_id, id), game.conversion, rng);
      ({ rowCount: updated } = await tx.query(
        `UPDATE participants
            SET status = 'done', completed_interactions = completed_interactions + 1,
                payment_interaction_id = $4, payment_amount = $5
          ${playing} AND completed_interactions = $3`,
        [id, state.id, before, payment.payment_interaction_id, payment.payment_amount],
      ));
    } else if (outcome.kind === 'completed') {
      ({ rowCount: updated } = await tx.query(
        `UPDATE participants
            SET status = 'waiting', completed_interactions = completed_interactions + 1, last_seen_at = NULL
          ${playing} AND completed_interactions = $3`,
        [id, state.id, before],
      ));
    } else if (outcome.kind === 'returned') {
      ({ rowCount: updated } = await tx.query(
        `UPDATE participants SET status = 'waiting', last_seen_at = NULL ${playing}`,
        [id, state.id],
      ));
    } else if (outcome.kind === 'dropped') {
      ({ rowCount: updated } = await tx.query(
        `UPDATE participants SET status = 'dropped', drop_reason = $3 ${playing}`,
        [id, state.id, outcome.reason],
      ));
    } else {
      ({ rowCount: updated } = await tx.query(
        `UPDATE participants SET status = 'excluded', excluded_reason = $3 ${playing}`,
        [id, state.id, outcome.reason],
      ));
    }
    if (updated !== 1) throw new Error(`changeInteraction: player ${role} of interaction ${state.id} was not playing it`);
  }
}

/**
 * The one transactional function for interaction changes after the match (CLAUDE.md, port map
 * "The one transactional function"): lock the interaction row, then both participants in id order,
 * read now once, let the engine apply every limit that has passed and then the call's inputs,
 * write the row and its events, update both participants (heartbeat, end effects, payment), and
 * build the caller's reply, all in one transaction. A call after the interaction has ended changes
 * nothing and writes nothing, not even the heartbeat (Q21). Returns null if there is no such row.
 */
export async function changeInteraction(
  db: Db,
  interactionId: string,
  input: ChangeInput,
  rng: Rng,
): Promise<ChangeResult | null> {
  return db.transaction(async (tx): Promise<ChangeResult | null> => {
    const before = await lockInteraction(tx, interactionId);
    if (!before) return null;
    await tx.query('SELECT id FROM participants WHERE id IN ($1, $2) ORDER BY id FOR UPDATE', [
      before.participant1_id,
      before.participant2_id,
    ]);
    const now = await readNow(tx);
    const game = await readPlayGame(tx, before.experiment_id);
    const role = input.kind === 'clock' ? null : roleOf(before, input.participantId);

    let state = before;
    const events: EventRow[] = [];
    let error: ActionError | null = null;
    let outcomes: Record<Role, PlayerOutcome> | null = null;
    let heard = false;
    for (const step of inputsOf(input, role)) {
      const result = reduce(state, step, now, rng, game);
      // The heartbeat counts while the interaction is live once the due limits are applied (Q21).
      if (step.type === 'heartbeat') heard = result.state.status === 'in_progress';
      state = result.state;
      events.push(...result.events);
      error ??= result.error;
      outcomes ??= result.outcomes;
    }

    await updateInteraction(tx, before, state);
    await insertEvents(tx, events);
    if (heard && input.kind !== 'clock') {
      await tx.query('UPDATE participants SET last_seen_at = $2 WHERE id = $1', [input.participantId, now]);
    }
    if (outcomes) await applyOutcomes(tx, state, outcomes, game, rng);

    let reply: GameReply | null = null;
    if (role !== null && input.kind !== 'clock') {
      const progress = await readProgress(tx, input.participantId);
      if (!progress) throw new Error(`changeInteraction: participant ${input.participantId} has no row`);
      // One clock for the whole reply: the view's, which the countdown runs against (rule 13).
      reply = { ...progress, serverNow: now.toISOString(), view: playerView(state, role, game, now) };
    }
    return { state, events, error, outcomes, reply };
  });
}
