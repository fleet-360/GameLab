/**
 * Participant entry (stage 3): the join page's experiment, the join itself, the session a page
 * resumes from, and the comprehension check. Spec sections 3, 4, 10 and 16; rules 10, 12 and 16;
 * Q7, Q9, Q14, Q15, Q18 and Q24. Responses hold only what the participant may see: never another
 * participant, and never a correct answer (rule 10).
 */
import { z } from 'zod';
import {
  gradeQuiz,
  isFull,
  MAX_QUESTIONS,
  MAX_QUIZ_ATTEMPTS,
  normalizeIdentifier,
  quizOutcome,
  VALIDATION_TEXT,
  windowsAt,
  type CapParticipant,
} from '../../src/engine/index.js';
import type { JoinReply, JoinWindowInfo, PublicExperiment, QuizReply } from '../../src/lib/api-types.js';
import { databaseError, readNow, type Queryable } from '../db/index.js';
import { participantToken, type ParticipantEnvName } from '../participant-auth.js';
import { lockExperiment, readSession, touchParticipant } from '../participants.js';
import { failure, idSchema, invalid, iso, parseBody, pathId } from './admin-common.js';
import type { Handler, HandlerResult, ParticipantHandler } from './types.js';

interface ExperimentRow {
  id: string;
  title: string;
  status: 'planned' | 'active' | 'closed';
  participant_cap: number;
  identifier_label: string;
  game_title: string;
}

interface WindowRow {
  id: string;
  window_index: number;
  join_opens_at: Date;
  join_closes_at: Date;
  session_ends_at: Date;
}

async function readExperiment(q: Queryable, id: string): Promise<ExperimentRow | null> {
  const { rows } = await q.query<ExperimentRow>(
    `SELECT x.id, x.title, x.status, x.participant_cap, x.identifier_label, g.title AS game_title
       FROM experiments x JOIN games g ON g.id = x.game_id
      WHERE x.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

async function readWindows(q: Queryable, experimentId: string): Promise<WindowRow[]> {
  const { rows } = await q.query<WindowRow>(
    `SELECT id, window_index, join_opens_at, join_closes_at, session_ends_at
       FROM participation_windows WHERE experiment_id = $1 ORDER BY join_opens_at`,
    [experimentId],
  );
  return rows;
}

/** Everyone who may still hold a place under the cap; the engine decides who does (Q14). */
async function readCapRows(q: Queryable, experimentId: string): Promise<CapParticipant[]> {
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

function windowInfo(window: WindowRow | null): JoinWindowInfo | null {
  if (!window) return null;
  return {
    index: window.window_index,
    joinOpensAt: iso(window.join_opens_at),
    joinClosesAt: iso(window.join_closes_at),
    sessionEndsAt: iso(window.session_ends_at),
  };
}

/**
 * GET /api/participant/experiments/:id: what the join page shows before a participant exists. The
 * window state is decided on the server's clock. An unknown or malformed id is 404.
 */
export const publicExperiment: Handler<ParticipantEnvName> = async (input, { db }) => {
  const id = pathId(input);
  if (!id) return failure(404, 'experiment_not_found');
  return db.transaction(async (tx): Promise<HandlerResult> => {
    const now = await readNow(tx);
    const experiment = await readExperiment(tx, id);
    if (!experiment) return failure(404, 'experiment_not_found');
    const { open, next } = windowsAt(await readWindows(tx, id), now);
    let joinState: PublicExperiment['joinState'];
    if (experiment.status === 'closed') joinState = 'closed';
    else if (open) joinState = isFull(await readCapRows(tx, id), experiment.participant_cap, now) ? 'full' : 'open';
    else joinState = next ? 'upcoming' : 'over';
    const body: PublicExperiment = {
      serverNow: iso(now),
      experiment: { id: experiment.id, title: experiment.title, gameTitle: experiment.game_title, identifierLabel: experiment.identifier_label },
      joinState,
      openWindow: windowInfo(open),
      nextWindow: windowInfo(next),
    };
    return { status: 200, body };
  });
};

/** Raw text is limited only to bound the work; the identifier rule itself is Q24's. */
const joinBody = z.strictObject({ experimentId: z.string().max(200), identifier: z.string().max(1000) });

/**
 * POST /api/participant/join. Under the experiment's advisory lock, so the unique identifier
 * (rule 12) and the cap (rule 16, Q14) hold under simultaneous joins: the experiment must not be
 * closed (planned is open, Q15), a window must be open now and becomes the participant's window
 * (Q9), the identifier must be new to the experiment, and the cap must have room.
 */
export const join: Handler<ParticipantEnvName> = async (input, { db, env }) => {
  const parsed = parseBody(joinBody, input.body);
  if (!parsed.ok) return parsed.result;
  const experimentId = idSchema.safeParse(parsed.data.experimentId);
  if (!experimentId.success) return failure(404, 'experiment_not_found');
  const identifier = normalizeIdentifier(parsed.data.identifier);
  if (identifier === null) return failure(400, 'identifier_invalid');
  const id = experimentId.data;
  try {
    return await db.transaction(async (tx): Promise<HandlerResult> => {
      await lockExperiment(tx, id);
      const now = await readNow(tx);
      const experiment = await readExperiment(tx, id);
      if (!experiment) return failure(404, 'experiment_not_found');
      if (experiment.status === 'closed') return failure(409, 'experiment_closed');
      const { open, next } = windowsAt(await readWindows(tx, id), now);
      if (!open) return failure(409, 'outside_window', { nextWindow: windowInfo(next) });
      const taken = await tx.query('SELECT 1 FROM participants WHERE experiment_id = $1 AND identifier = $2', [id, identifier]);
      if (taken.rowCount > 0) return failure(409, 'already_joined');
      if (isFull(await readCapRows(tx, id), experiment.participant_cap, now)) return failure(409, 'full');
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO participants (experiment_id, window_id, identifier, status, last_seen_at, created_at)
         VALUES ($1, $2, $3, 'entering', $4, $4)
         RETURNING id`,
        [id, open.id, identifier, now],
      );
      const participantId = inserted.rows[0]?.id;
      const session = participantId === undefined ? null : await readSession(tx, participantId);
      if (participantId === undefined || !session) throw new Error('join: the new participant was not found');
      const body: JoinReply = { token: participantToken({ id: participantId, experimentId: id }, now, env), session };
      return { status: 201, body };
    });
  } catch (error) {
    // The lock makes both impossible; the constraints still decide if anything gets past it.
    const { code, constraint } = databaseError(error);
    if (code === '23505' && constraint === 'participants_experiment_identifier_unique') return failure(409, 'already_joined');
    if (code === '23514' && constraint === 'participants_identifier_normalized') return failure(400, 'identifier_invalid');
    throw error;
  }
};

/**
 * GET /api/participant/session: where the participant stands, with what their screens show. A
 * heartbeat while they are entering, waiting or playing; rule 9 first for a waiting caller. The
 * instructions and quiz screens call it every 60 seconds (Q14 counts them while they do).
 */
export const participantSession: ParticipantHandler = async (_input, { db, participant }) => {
  const session = await db.transaction(async (tx) => ((await touchParticipant(tx, participant.id)) ? readSession(tx, participant.id) : null));
  if (!session) return failure(401, 'token_invalid');
  return { status: 200, body: session };
};

const quizBody = z.strictObject({ answers: z.array(z.number()).max(MAX_QUESTIONS) });

/**
 * POST /api/participant/quiz: one attempt of the comprehension check (rule 10). Only an entering
 * participant with an attempt left may answer. A pass joins the matching pool, a first failure
 * goes back to the instructions (Q18), and a second excludes with quiz_failed. The reply says only
 * whether the attempt passed, never which answers were right.
 */
export const submitQuiz: ParticipantHandler = async (input, { db, participant }) => {
  const parsed = parseBody(quizBody, input.body);
  if (!parsed.ok) return parsed.result;
  return db.transaction(async (tx): Promise<HandlerResult> => {
    const found = await tx.query<{ status: string; game_id: string }>(
      `SELECT p.status, x.game_id FROM participants p JOIN experiments x ON x.id = p.experiment_id
        WHERE p.id = $1 FOR UPDATE OF p`,
      [participant.id],
    );
    const row = found.rows[0];
    if (!row) return failure(401, 'token_invalid');
    const now = await readNow(tx);
    const counted = await tx.query<{ attempts: number }>(
      'SELECT count(*)::int AS attempts FROM comprehension_attempts WHERE participant_id = $1',
      [participant.id],
    );
    const attempts = counted.rows[0]?.attempts ?? 0;
    if (row.status !== 'entering' || attempts >= MAX_QUIZ_ATTEMPTS) {
      return failure(409, 'quiz_closed', { session: await readSession(tx, participant.id) });
    }
    const keys = await tx.query<{ id: string; option_count: number; correct_index: number }>(
      `SELECT id, cardinality(options) AS option_count, correct_index
         FROM comprehension_questions WHERE game_id = $1 ORDER BY position`,
      [row.game_id],
    );
    const grade = gradeQuiz(keys.rows, parsed.data.answers);
    if (!grade) return invalid([{ field: 'answers', code: 'invalid', message: VALIDATION_TEXT.invalid }]);
    const attempt = attempts + 1;
    const answers = keys.rows.map((key, index) => ({
      question_id: key.id,
      selected_index: parsed.data.answers[index],
      correct: grade.correct[index],
    }));
    await tx.query(
      `INSERT INTO comprehension_attempts
         (participant_id, attempt_number, answers, correct_count, question_count, passed, submitted_at)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)`,
      [participant.id, attempt, JSON.stringify(answers), grade.correct_count, grade.question_count, grade.passed, now],
    );
    const outcome = quizOutcome(attempt, grade.passed);
    if (outcome === 'waiting') {
      await tx.query(`UPDATE participants SET status = 'waiting', last_seen_at = $2 WHERE id = $1`, [participant.id, now]);
    } else if (outcome === 'excluded') {
      await tx.query(
        `UPDATE participants SET status = 'excluded', excluded_reason = 'quiz_failed', last_seen_at = $2 WHERE id = $1`,
        [participant.id, now],
      );
    } else {
      await tx.query('UPDATE participants SET last_seen_at = $2 WHERE id = $1', [participant.id, now]);
    }
    const session = await readSession(tx, participant.id);
    if (!session) throw new Error('quiz: the participant was not found');
    const body: QuizReply = { passed: grade.passed, attempt, excluded: outcome === 'excluded', session };
    return { status: 200, body };
  });
};
