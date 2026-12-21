/**
 * POST /api/participant/lobby: the waiting screen's poll, every 1.5 seconds. It is the waiting
 * participant's heartbeat, runs the lazy sweep, and matches (rule 8, Q3, Q30): only among live
 * participants, in a transaction under the experiment's advisory lock, so no participant is ever
 * in two interactions. Both matched players see "playing" at their next lobby reply, whichever of
 * them triggered the match.
 */
import { randomUUID } from 'node:crypto';
import { isLive, matchParticipant, partnerCandidates, type MatchExperiment, type PoolParticipant } from '../../src/engine/index.js';
import type { LobbyReply } from '../../src/lib/api-types.js';
import { readNow, type Queryable } from '../db/index.js';
import { insertEvents, insertInteraction } from '../interactions.js';
import {
  dropLeftWhileWaiting,
  lockExperiment,
  lockPool,
  readPool,
  readProgress,
  touchParticipant,
  type PoolRow,
} from '../participants.js';
import { sweepExperiment } from '../sweep.js';
import { failure } from './admin-common.js';
import type { HandlerResult, ParticipantHandler } from './types.js';

async function readMatchExperiment(q: Queryable, id: string): Promise<MatchExperiment> {
  const { rows } = await q.query<MatchExperiment>(
    'SELECT id, status, mode, decision_seconds, learning_interactions FROM experiments WHERE id = $1',
    [id],
  );
  const experiment = rows[0];
  if (!experiment) throw new Error('lobby: the experiment of a valid token was not found');
  return experiment;
}

function poolParticipant(row: PoolRow): PoolParticipant {
  return {
    id: row.id,
    last_seen_at: row.last_seen_at,
    last_partner_id: row.last_partner_id,
    completed_interactions: row.completed_interactions,
  };
}

async function reply(q: Queryable, participantId: string, pooled: number | null): Promise<HandlerResult> {
  const progress = await readProgress(q, participantId);
  if (!progress) return failure(401, 'token_invalid');
  if (progress.status === 'entering') return failure(409, 'quiz_not_passed');
  const body: LobbyReply = { ...progress, pooled };
  return { status: 200, body };
}

type Plan = { kind: 'reply' } | { kind: 'touch'; pooled: number } | { kind: 'match' };

export const lobby: ParticipantHandler = async (_input, { db, participant, rng }) => {
  const experimentId = participant.experimentId;
  await sweepExperiment(db, experimentId, rng);

  // Without locks: is the caller waiting, and is anyone there to be matched with? Most polls find
  // nobody, and then only the caller's own row is locked, for the heartbeat.
  const plan = await db.transaction(async (tx): Promise<Plan> => {
    const pool = await readPool(tx, experimentId);
    const me = pool.find((row) => row.id === participant.id);
    if (!me) return { kind: 'reply' };
    const now = await readNow(tx);
    const experiment = await readMatchExperiment(tx, experimentId);
    const caller = { ...poolParticipant(me), last_seen_at: now };
    const candidates = partnerCandidates(caller, pool.map(poolParticipant), experiment, now);
    if (experiment.status !== 'closed' && candidates.length > 0) return { kind: 'match' };
    return { kind: 'touch', pooled: candidates.length + 1 };
  });

  if (plan.kind === 'reply') return reply(db, participant.id, null);
  if (plan.kind === 'touch') {
    return db.transaction(async (tx) => {
      if (!(await touchParticipant(tx, participant.id))) return failure(401, 'token_invalid');
      return reply(tx, participant.id, plan.pooled);
    });
  }

  return db.transaction(async (tx): Promise<HandlerResult> => {
    await lockExperiment(tx, experimentId);
    const rows = await lockPool(tx, experimentId, participant.id);
    const now = await readNow(tx);
    const me = rows.find((row) => row.id === participant.id);
    if (!me) return failure(401, 'token_invalid');
    if (me.status !== 'waiting') return reply(tx, participant.id, null);
    // Rule 9 for everyone locked, so nobody due to leave is matched.
    const dropped = await dropLeftWhileWaiting(tx, rows, now);
    if (dropped.has(me.id)) return reply(tx, participant.id, null);
    await tx.query('UPDATE participants SET last_seen_at = $2 WHERE id = $1', [me.id, now]);

    const caller = { ...poolParticipant(me), last_seen_at: now };
    const waiting = rows
      .filter((row) => row.status === 'waiting' && !dropped.has(row.id))
      .map((row) => (row.id === me.id ? caller : poolParticipant(row)));
    const experiment = await readMatchExperiment(tx, experimentId);
    const match = matchParticipant({ caller, waiting, experiment, interactionId: randomUUID(), now, rng });
    if (!match) return reply(tx, participant.id, waiting.filter((p) => isLive(p, now)).length);

    const { interaction, start } = match;
    await insertInteraction(tx, interaction);
    await insertEvents(tx, [start]);
    const moved = await tx.query(
      `UPDATE participants
          SET status = 'playing',
              last_partner_id = CASE WHEN id = $1::uuid THEN $2::uuid ELSE $1::uuid END,
              last_interaction_id = $3
        WHERE id IN ($1::uuid, $2::uuid) AND status = 'waiting'`,
      [interaction.participant1_id, interaction.participant2_id, interaction.id],
    );
    // Both rows are locked and waiting, so this cannot happen; if it did, nothing is committed.
    if (moved.rowCount !== 2) throw new Error('lobby: a matched participant was no longer waiting');
    return reply(tx, participant.id, null);
  });
};
