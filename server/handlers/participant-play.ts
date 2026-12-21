/**
 * POST /api/participant/state and POST /api/participant/action: live play (rules 1-7, 11 and 13),
 * served by api/participant.ts with the rest of the participant traffic. Each call is one
 * changeInteraction transaction on the caller's current interaction (server/interactions.ts), and
 * answers with the caller's own progress and view (GameReply). The state call runs the experiment's
 * lazy sweep first; the action call brings only its own interaction up to date (port map, "Route
 * table"). A refused action answers 409, or 400 for an action the game does not have, with the same
 * reply in `state`, so the screen shows what happened at once.
 */
import { z } from 'zod';
import { ACTION_ERROR_STATUS } from '../../src/engine/index.js';
import type { Db } from '../db/index.js';
import { changeInteraction, type ChangeInput, type ChangeResult } from '../interactions.js';
import { sweepExperiment } from '../sweep.js';
import { failure, idSchema } from './admin-common.js';
import type { HandlerResult, ParticipantHandler } from './types.js';

const actionIndex = z.int().min(0).max(1000);
const version = z.int().min(0);

/** The game decides which action indexes exist; the body only has to be well formed. */
const actionBody = z.discriminatedUnion('kind', [
  z.strictObject({
    interactionId: idSchema,
    kind: z.literal('initial'),
    actionIndex,
    // Never filled in from the row: a click made on the first chance must not count for the second.
    chance: z.union([z.literal(1), z.literal(2)]),
  }),
  z.strictObject({ interactionId: idSchema, kind: z.literal('change'), actionIndex, version }),
  z.strictObject({ interactionId: idSchema, kind: z.literal('keep'), version }),
]);

/**
 * The caller's current interaction: the last one matching put them in, ended or not. Undefined when
 * the participant row is gone (released, Q23); null before their first match.
 */
async function currentInteraction(db: Db, participantId: string): Promise<string | null | undefined> {
  const { rows } = await db.query<{ last_interaction_id: string | null }>(
    'SELECT last_interaction_id FROM participants WHERE id = $1',
    [participantId],
  );
  return rows[0] === undefined ? undefined : rows[0].last_interaction_id;
}

function replyOf(result: ChangeResult | null): NonNullable<ChangeResult['reply']> {
  // last_interaction_id is a foreign key, so the row exists, and a participant call has a reply.
  if (!result?.reply) throw new Error('play: the current interaction of a participant was not found');
  return result.reply;
}

export const gameState: ParticipantHandler = async (_input, { db, participant, rng }) => {
  await sweepExperiment(db, participant.experimentId, rng);
  const current = await currentInteraction(db, participant.id);
  if (current === undefined) return failure(401, 'token_invalid');
  if (current === null) return failure(409, 'no_interaction');
  const result = await changeInteraction(db, current, { kind: 'state', participantId: participant.id }, rng);
  return { status: 200, body: replyOf(result) };
};

/**
 * A click names the interaction it was made on. One that is no longer the caller's current
 * interaction has ended (a participant is matched again only after their last one ended), so the
 * click is refused as `ended`; the call still counts as a state call on the current interaction,
 * whose reply it shows.
 */
export const gameAction: ParticipantHandler = async (input, { db, participant, rng }): Promise<HandlerResult> => {
  const parsed = actionBody.safeParse(input.body);
  if (!parsed.success) return failure(400, 'bad_request');
  const current = await currentInteraction(db, participant.id);
  if (current === undefined) return failure(401, 'token_invalid');
  if (current === null) return failure(409, 'no_interaction');
  const earlier = parsed.data.interactionId !== current;
  const change: ChangeInput = earlier
    ? { kind: 'state', participantId: participant.id }
    : { kind: 'action', participantId: participant.id, action: parsed.data };
  const result = await changeInteraction(db, current, change, rng);
  const reply = replyOf(result);
  const error = earlier ? 'ended' : (result?.error ?? null);
  if (error === null) return { status: 200, body: reply };
  return failure(ACTION_ERROR_STATUS[error], error, { state: reply });
};
