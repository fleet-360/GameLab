/**
 * Participant SQL shared by the join, session, quiz and lobby handlers, the matching transaction
 * and the sweep: the experiment's advisory lock, the locked waiting pool, rule 9's drop, and the
 * replies a participant may see. Lock order (CLAUDE.md): the experiment's advisory lock, then
 * interaction rows, then participant rows, each by id.
 */
import { leftWhileWaiting, type CapParticipant, type ParticipantStatus, type PayoffRow } from '../src/engine/index.js';
import type { ParticipantProgress, ParticipantReason, ParticipantSession } from '../src/lib/api-types.js';
import { readNow, type Queryable, type Tx } from './db/index.js';

/** The key space of the experiment's advisory lock, apart from the migration and login locks. */
export const EXPERIMENT_LOCK_CLASS = 0x45585052; // "EXPR"

/** The second key: the first 32 bits of the experiment id. Two experiments that share it only wait for each other. */
export function experimentLockKey(experimentId: string): number {
  return Buffer.from(experimentId.replaceAll('-', '').slice(0, 8), 'hex').readInt32BE(0);
}

/**
 * The experiment's advisory lock, held until the transaction ends. Joins, matches, releases and
 * the waiting sweep take it first, so the cap count (rule 16), the unique identifier (rule 12) and
 * each participant's single interaction hold under simultaneous requests.
 */
export async function lockExperiment(tx: Tx, experimentId: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [EXPERIMENT_LOCK_CLASS, experimentLockKey(experimentId)]);
}

/** A participant row as matching and rule 9 read it. */
export interface PoolRow {
  id: string;
  status: ParticipantStatus;
  last_seen_at: Date | null;
  last_partner_id: string | null;
  completed_interactions: number;
  created_at: Date;
  /** Their own window's session end (Q9). */
  session_ends_at: Date;
  /** When their last interaction ended, if any (Q21). */
  last_ended_at: Date | null;
}

const POOL_SELECT = `
  SELECT p.id, p.status, p.last_seen_at, p.last_partner_id, p.completed_interactions, p.created_at,
         w.session_ends_at, li.ended_at AS last_ended_at
    FROM participants p
    JOIN participation_windows w ON w.id = p.window_id
    LEFT JOIN interactions li ON li.id = p.last_interaction_id`;

/**
 * Locks the experiment's waiting participants, and the caller's row when one is given, in id
 * order. Call it after lockExperiment, so `now` is read after every lock (CLAUDE.md).
 */
export async function lockPool(tx: Tx, experimentId: string, callerId: string | null): Promise<PoolRow[]> {
  const { rows } = await tx.query<PoolRow>(
    `${POOL_SELECT}
      WHERE p.experiment_id = $1 AND (p.status = 'waiting' OR p.id = $2::uuid)
      ORDER BY p.id
        FOR UPDATE OF p`,
    [experimentId, callerId],
  );
  return rows;
}

/** The experiment's waiting participants, unlocked: only to decide whether matching is worth its lock. */
export async function readPool(q: Queryable, experimentId: string): Promise<PoolRow[]> {
  const { rows } = await q.query<PoolRow>(`${POOL_SELECT} WHERE p.experiment_id = $1 AND p.status = 'waiting'`, [experimentId]);
  return rows;
}

/** Rule 9 on locked rows: every waiting one that is due leaves as left_while_waiting. Returns their ids. */
export async function dropLeftWhileWaiting(tx: Tx, rows: readonly PoolRow[], now: Date): Promise<Set<string>> {
  const due = rows.filter((row) => row.status === 'waiting' && leftWhileWaiting(row, now)).map((row) => row.id);
  if (due.length > 0) {
    await tx.query(
      `UPDATE participants SET status = 'dropped', drop_reason = 'left_while_waiting'
        WHERE id IN (SELECT jsonb_array_elements_text($1::jsonb)::uuid) AND status = 'waiting'`,
      [JSON.stringify(due)],
    );
  }
  return new Set(due);
}

/**
 * A call from the participant that needs no other row: locks theirs, applies rule 9 if they are
 * waiting, and otherwise records the heartbeat while they are entering, waiting or playing.
 * Returns false when the row is gone (a released participant, Q23).
 */
export async function touchParticipant(tx: Tx, participantId: string): Promise<boolean> {
  const { rows } = await tx.query<PoolRow>(`${POOL_SELECT} WHERE p.id = $1 FOR UPDATE OF p`, [participantId]);
  const row = rows[0];
  if (!row) return false;
  const now = await readNow(tx);
  if ((await dropLeftWhileWaiting(tx, [row], now)).size > 0) return true;
  if (row.status === 'entering' || row.status === 'waiting' || row.status === 'playing') {
    await tx.query('UPDATE participants SET last_seen_at = $2 WHERE id = $1', [participantId, now]);
  }
  return true;
}

/** Q7: the first and last two characters, or only the first for 5 characters or fewer. */
export function maskIdentifier(identifier: string): string {
  const characters = Array.from(identifier);
  if (characters.length <= 5) return `${characters[0] ?? ''}…`;
  return `${characters.slice(0, 2).join('')}…${characters.slice(-2).join('')}`;
}

interface ProgressRow {
  server_now: Date;
  status: ParticipantStatus;
  excluded_reason: ParticipantReason | null;
  drop_reason: ParticipantReason | null;
  quiz_attempts: number;
  completed_interactions: number;
  learning_interactions: number;
  interaction_id: string | null;
  interaction_number: number | null;
  interaction_is_test: boolean | null;
  payment_amount: string | null;
  payment_number: number | null;
  payment_is_test: boolean | null;
  payment_my_action: string | null;
  payment_other_action: string | null;
  payment_points: string | null;
  conversion: string;
}

interface SessionRow extends ProgressRow {
  identifier: string;
  experiment_id: string;
  experiment_title: string;
  identifier_label: string;
  game_id: string;
  game_title: string;
  actions1: string[];
  actions2: string[];
  payoffs: PayoffRow[];
  instructions: string;
  show_table: boolean;
}

const PROGRESS_COLUMNS = `
  date_trunc('milliseconds', clock_timestamp()) AS server_now,
  p.status, p.excluded_reason, p.drop_reason, p.completed_interactions, p.payment_amount, x.learning_interactions,
  (SELECT count(*)::int FROM comprehension_attempts a WHERE a.participant_id = p.id) AS quiz_attempts,
  i.id AS interaction_id,
  CASE WHEN i.participant1_id = p.id THEN i.participant1_interaction_number ELSE i.participant2_interaction_number END
    AS interaction_number,
  CASE WHEN i.participant1_id = p.id THEN i.participant1_is_test ELSE i.participant2_is_test END AS interaction_is_test,
  CASE WHEN pi.participant1_id = p.id THEN pi.participant1_interaction_number ELSE pi.participant2_interaction_number END
    AS payment_number,
  CASE WHEN pi.participant1_id = p.id THEN pi.participant1_is_test ELSE pi.participant2_is_test END AS payment_is_test,
  (SELECT CASE WHEN pi.participant1_id = p.id THEN pg.actions1[pi.final_action1_index + 1] ELSE pg.actions2[pi.final_action2_index + 1] END
     FROM games pg WHERE pg.id = x.game_id) AS payment_my_action,
  (SELECT CASE WHEN pi.participant1_id = p.id THEN pg.actions2[pi.final_action2_index + 1] ELSE pg.actions1[pi.final_action1_index + 1] END
     FROM games pg WHERE pg.id = x.game_id) AS payment_other_action,
  CASE WHEN pi.participant1_id = p.id THEN pi.final_payoff1::text ELSE pi.final_payoff2::text END AS payment_points,
  x.conversion::text AS conversion`;

const PROGRESS_FROM = `
  FROM participants p
  JOIN experiments x ON x.id = p.experiment_id
  LEFT JOIN interactions i ON i.id = p.last_interaction_id AND p.status = 'playing'
  LEFT JOIN interactions pi ON pi.id = p.payment_interaction_id`;

/** A numeric column's text without trailing zeros (PGlite gives "0.40" for numeric(10,2)), as the exports print it. */
function plainNumber(text: string | null): string {
  return text === null ? '' : String(Number(text));
}

function toProgress(row: ProgressRow): ParticipantProgress {
  return {
    serverNow: row.server_now.toISOString(),
    status: row.status,
    reason: row.excluded_reason ?? row.drop_reason,
    quizAttempts: row.quiz_attempts,
    completedInteractions: row.completed_interactions,
    totalInteractions: row.learning_interactions + 1,
    interaction:
      row.interaction_id === null
        ? null
        : { id: row.interaction_id, number: row.interaction_number ?? 0, isTest: row.interaction_is_test === true },
    payment:
      row.status === 'done' && row.payment_amount !== null
        ? {
            amount: row.payment_amount,
            interactionNumber: row.payment_number ?? 0,
            isTest: row.payment_is_test === true,
            myAction: row.payment_my_action ?? '',
            otherAction: row.payment_other_action ?? '',
            points: plainNumber(row.payment_points),
            conversion: plainNumber(row.conversion),
          }
        : null,
  };
}

/** Where the participant stands, as the lobby reports it; null if the row is gone (released, Q23). */
export async function readProgress(q: Queryable, participantId: string): Promise<ParticipantProgress | null> {
  const { rows } = await q.query<ProgressRow>(`SELECT ${PROGRESS_COLUMNS} ${PROGRESS_FROM} WHERE p.id = $1`, [participantId]);
  const row = rows[0];
  return row ? toProgress(row) : null;
}

/**
 * Everything the join page needs to resume: progress, the experiment's texts, the masked
 * identifier, and the game with its questions but never their correct answers (rule 10).
 */
export async function readSession(q: Queryable, participantId: string): Promise<ParticipantSession | null> {
  const { rows } = await q.query<SessionRow>(
    `SELECT ${PROGRESS_COLUMNS},
            p.identifier, x.id AS experiment_id, x.title AS experiment_title, x.identifier_label,
            g.id AS game_id, g.title AS game_title, g.actions1, g.actions2, g.payoffs, g.instructions, g.show_table
       ${PROGRESS_FROM}
       JOIN games g ON g.id = x.game_id
      WHERE p.id = $1`,
    [participantId],
  );
  const row = rows[0];
  if (!row) return null;
  const questions = await q.query<{ question: string; options: string[] }>(
    `SELECT question, options FROM comprehension_questions WHERE game_id = $1 ORDER BY position`,
    [row.game_id],
  );
  return {
    ...toProgress(row),
    experiment: { id: row.experiment_id, title: row.experiment_title, gameTitle: row.game_title, identifierLabel: row.identifier_label },
    maskedIdentifier: maskIdentifier(row.identifier),
    game: {
      title: row.game_title,
      actions1: row.actions1,
      actions2: row.actions2,
      payoffs: row.payoffs,
      instructions: row.instructions,
      show_table: row.show_table,
      questions: questions.rows.map((question) => ({ question: question.question, options: question.options })),
    },
  };
}

/** Everyone who may still hold a place under the cap; the engine decides who does (Q14). */
export async function readCapRows(q: Queryable, experimentId: string): Promise<CapParticipant[]> {
  const { rows } = await q.query<CapParticipant>(
    `SELECT p.status, p.last_seen_at, p.created_at, w.session_ends_at, li.ended_at AS last_ended_at
       FROM participants p
       JOIN participation_windows w ON w.id = p.window_id
       LEFT JOIN interactions li ON li.id = p.last_interaction_id
      WHERE p.experiment_id = $1 AND p.status IN ('entering', 'waiting', 'playing')`,
    [experimentId],
  );
  return rows;
}
