import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { advance, applyState, ensureLiveState, stateFor, lastSeenFor, initialStartFor, resolveSignalId, recordRateLimit, isRateLimited, markOwnerSeen, HEARTBEAT_MS, nowIso } from '../../shared/roundLogic.ts';

export default async function (req) {
  const base44 = createClientFromRequest(req);
  const entities = base44.asServiceRole.entities;
  try {
    const body = await req.json().catch(() => ({}));
    const interactionId = body.interaction_id;
    const participantId = body.participant_id;
    if (!interactionId || !participantId) {
      return Response.json({ error: 'interaction_id ו-participant_id נדרשים' }, { status: 400 });
    }

    const now = Date.now();
    let interaction = await entities.Interaction
      .get(interactionId)
      .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!interaction) return Response.json({ error: 'האינטראקציה לא נמצאה' }, { status: 404 });

    const role = interaction.participant1_id === participantId ? 1
      : interaction.participant2_id === participantId ? 2 : null;
    if (!role) return Response.json({ error: 'אינך שייך לאינטראקציה זו' }, { status: 403 });

    interaction = await ensureLiveState(entities, interaction, now);
    // The signal record id lets the browser read it by id, in the `get` bucket.
    const signalId = await resolveSignalId(entities, interaction);
    const reply = (it) => Response.json({ ...stateFor(it, role), signalId });

    // This player's initial decision window starts the moment the screen first
    // shows it, so each player gets the full decision time of their own.
    if (interaction.status === 'in_progress' && interaction.phase === 'initial' && !initialStartFor(interaction, role)) {
      const started = await applyState(entities, interaction, {
        [role === 1 ? 'initial_start1' : 'initial_start2']: nowIso(now)
      });
      interaction = started || await entities.Interaction.get(interactionId);
    }

    interaction = await advance(entities, interaction, now);

    // The heartbeat and the turn's seen stamp go out as one plain write: neither
    // is a state transition, so neither needs a guarded update.
    const patches = {};
    if (interaction.status === 'in_progress' && now - lastSeenFor(interaction, role) > HEARTBEAT_MS) {
      patches[role === 1 ? 'p1_last_seen' : 'p2_last_seen'] = nowIso(now);
    }
    // A response that hands the turn to its owner starts that owner's clock.
    interaction = await markOwnerSeen(entities, interaction, role, now, patches);
    return reply(interaction);
  } catch (error) {
    console.error(`[gameState] ${error?.message || error}`);
    const limited = isRateLimited(error);
    if (limited) await recordRateLimit(entities, 'function:gameState', error.message);
    return Response.json({ error: error.message || 'שגיאה בקריאת המצב' }, { status: limited ? 429 : (error?.status || 500) });
  }
}