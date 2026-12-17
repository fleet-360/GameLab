import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import {
  advance, ensureLiveState, stateFor, bothChosen, actionOf, nowIso, initialStartFor,
  applyStep, keepTurn, changeAction, turnPhaseStart, turnPhaseEvent, completeRound, resolveSignalId, recordRateLimit, isRateLimited, markOwnerSeen
} from '../../shared/roundLogic.ts';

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
    // A player drawn as first mover gets the turn in the response to their own
    // initial choice, so the reply itself stamps seen_at.
    const reply = async (it) => Response.json({ ...stateFor(await markOwnerSeen(entities, it, role, now), role), signalId });
    interaction = await advance(entities, interaction, now);
    if (interaction.status !== 'in_progress') return await reply(interaction);

    const reload = async () => entities.Interaction.get(interactionId);
    const action = body.action === undefined || body.action === null ? null : Number(body.action);
    const keep = !!body.keep;
    const myAction = actionOf(interaction, role);

    if (interaction.phase === 'initial') {
      if (keep || action === null || !Number.isInteger(action)) {
        return Response.json({ error: 'נדרשת בחירה של פעולה' }, { status: 400 });
      }
      const actions = role === 1 ? interaction.game_snapshot?.actions1 : interaction.game_snapshot?.actions2;
      if (!Array.isArray(actions) || action < 0 || action >= actions.length) {
        return Response.json({ error: 'פעולה לא חוקית' }, { status: 400 });
      }
      const key = role === 1 ? 'current_action1' : 'current_action2';
      const initKey = role === 1 ? 'initial_action1' : 'initial_action2';

      // The initial choice is made once. A repeated click is refused here and
      // writes no event, so the first choice stays the only one on record.
      if (interaction[initKey] !== undefined && interaction[initKey] !== null) {
        return Response.json({
          error: 'הבחירה הראשונית כבר נקבעה ואינה ניתנת לשינוי',
          ...stateFor(interaction, role)
        }, { status: 409 });
      }

      const start = initialStartFor(interaction, role) || now;
      const patch = {
        [key]: action,
        [initKey]: action,
        [role === 1 ? 'p1_last_seen' : 'p2_last_seen']: nowIso(now)
      };
      if (!initialStartFor(interaction, role)) {
        patch[role === 1 ? 'initial_start1' : 'initial_start2'] = nowIso(now);
      }

      // The second choice also opens the turn phase: one guarded write, not two.
      const otherKey = role === 1 ? 'current_action2' : 'current_action1';
      const opensTurn = interaction.mode !== 'single'
        && interaction[otherKey] !== null && interaction[otherKey] !== undefined;
      const draw = Math.random();
      const firstMover = draw < 0.5 ? 1 : 2;
      const events = [{
        participantId,
        type: 'initial_choice',
        actionIndex: action,
        timestamp: nowIso(now),
        metadata: { seen_at: nowIso(start), decision_ms: now - start }
      }];
      if (opensTurn) {
        Object.assign(patch, turnPhaseStart(interaction, now, firstMover, role));
        events.push(turnPhaseEvent(now, firstMover, draw));
      }

      const updated = await applyStep(entities, interaction, patch, events);
      interaction = updated || await reload();

      if (interaction.status === 'in_progress' && interaction.mode === 'single' && bothChosen(interaction)) {
        const done = await completeRound(entities, interaction, now);
        interaction = done?.interaction || await reload();
      }
      return await reply(interaction);
    }

    if (interaction.phase === 'turn') {
      if (interaction.current_turn !== role) {
        return Response.json({ error: 'לא תורך כרגע', ...stateFor(interaction, role) }, { status: 409 });
      }
      const seen = interaction.owner_seen_at || nowIso(now);
      const metadata = { seen_at: seen, decision_ms: now - Date.parse(seen) };

      if (keep || action === null || action === myAction) {
        const res = await keepTurn(entities, interaction, now, [{
          participantId, type: 'keep', actionIndex: myAction, timestamp: nowIso(now), metadata
        }]);
        interaction = res?.interaction || await reload();
        return await reply(interaction);
      }

      const actions = role === 1 ? interaction.game_snapshot?.actions1 : interaction.game_snapshot?.actions2;
      if (!Number.isInteger(action) || action < 0 || action >= (actions?.length || 0)) {
        return Response.json({ error: 'פעולה לא חוקית' }, { status: 400 });
      }
      const updated = await changeAction(entities, interaction, role, action, now, [{
        participantId, type: 'change', actionIndex: action, timestamp: nowIso(now), metadata: { ...metadata, previous: myAction }
      }]);
      interaction = updated || await reload();
      return await reply(interaction);
    }

    return await reply(interaction);
  } catch (error) {
    console.error(`[gameAction] ${error?.message || error}`);
    const limited = isRateLimited(error);
    if (limited) await recordRateLimit(entities, 'function:gameAction', error.message);
    return Response.json({ error: error.message || 'שגיאה בשליחת הפעולה' }, { status: limited ? 429 : (error?.status || 500) });
  }
}