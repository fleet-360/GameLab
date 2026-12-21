/**
 * POST /api/admin/experiments/:id/participants/release (Q23): frees the identifier of a
 * participant who joined but never answered the comprehension check, so the person can join
 * again (rule 12 keeps one participant per identifier). Anyone else stays: their rows hold
 * attempts or events, which are append-only. The button comes with the status page in stage 5.
 */
import { z } from 'zod';
import { normalizeIdentifier } from '../../src/engine/index.js';
import type { ReleaseReply } from '../../src/lib/api-types.js';
import { lockExperiment } from '../participants.js';
import { BAD_ID, failure, parseBody, pathId } from './admin-common.js';
import type { AdminHandler, HandlerResult } from './types.js';

const releaseBody = z.strictObject({ identifier: z.string().max(1000) });

export const releaseParticipant: AdminHandler = async (input, { db }) => {
  const id = pathId(input);
  if (!id) return BAD_ID;
  const parsed = parseBody(releaseBody, input.body);
  if (!parsed.ok) return parsed.result;
  const identifier = normalizeIdentifier(parsed.data.identifier);
  if (identifier === null) return failure(400, 'identifier_invalid');
  return db.transaction(async (tx): Promise<HandlerResult> => {
    // The same lock as a join, so a release and a join of the same identifier never interleave.
    await lockExperiment(tx, id);
    const experiment = await tx.query('SELECT 1 FROM experiments WHERE id = $1', [id]);
    if (experiment.rowCount === 0) return failure(404, 'experiment_not_found');
    const found = await tx.query<{ id: string; status: string; attempts: number }>(
      `SELECT p.id, p.status,
              (SELECT count(*)::int FROM comprehension_attempts a WHERE a.participant_id = p.id) AS attempts
         FROM participants p
        WHERE p.experiment_id = $1 AND p.identifier = $2
          FOR UPDATE OF p`,
      [id, identifier],
    );
    const participant = found.rows[0];
    if (!participant) return failure(404, 'participant_not_found');
    if (participant.status !== 'entering' || participant.attempts > 0) return failure(409, 'release_refused');
    await tx.query('DELETE FROM participants WHERE id = $1', [participant.id]);
    const body: ReleaseReply = { released: { identifier } };
    return { status: 200, body };
  });
};
