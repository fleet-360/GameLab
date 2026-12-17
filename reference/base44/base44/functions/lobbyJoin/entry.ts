import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { runMatch, HEARTBEAT_MS, STUCK_MS } from '../../shared/matchmaking.ts';
import { calculatePayment } from '../../shared/gameLogic.ts';

async function activeInteractionFor(entities, participant) {
  if (!participant.last_interaction_id) return null;
  const interaction = await entities.Interaction
    .get(participant.last_interaction_id)
    .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
  if (!interaction || interaction.status !== 'in_progress') return null;
  if (interaction.participant1_id !== participant.id && interaction.participant2_id !== participant.id) return null;
  return interaction;
}

const REASON_TEXT = {
  test_cleanup: 'ההשתתפות הופסקה על ידי מנהל הניסוי',
  no_heartbeat: 'החיבור שלכם לא היה פעיל כשהגיע תורכם להחליט',
  turn_not_seen: 'ההחלטה לא נפתחה אצלכם בזמן',
  dropout: 'האינטראקציה נותקה לפני שהסתיימה',
  quiz_failed: 'לא עברתם את בדיקת ההבנה בשני הניסיונות',
  left_while_waiting: 'לא הייתם מחוברים בזמן שהמתנתם לשידוך'
};

// An excluded participant carries the reason on the record; a dropped one has
// the cause in the disconnect event of the interaction.
async function exclusionReason(entities, participant) {
  if (participant.excluded_reason) {
    return REASON_TEXT[participant.excluded_reason] || participant.excluded_reason;
  }
  const page = await entities.Event
    .filter({ participant_id: participant.id, event_type: 'disconnect' }, { sort: '-created_date', limit: 1 })
    .catch(() => ({ items: [] }));
  const reason = (page?.items || [])[0]?.metadata?.reason;
  return REASON_TEXT[reason] || 'ההשתתפות הסתיימה';
}

async function finalizePayment(entities, participant, experiment) {
  const page = await entities.Interaction.filter(
    { experiment_id: participant.experiment_id, status: 'completed' },
    { limit: 200 }
  );
  const mine = (page?.items || []).filter(
    i => i.participant1_id === participant.id || i.participant2_id === participant.id
  );
  const result = calculatePayment(mine, participant.id, experiment.conversion);
  await entities.Participant.update(participant.id, {
    status: 'done',
    payment_interaction_id: result.interactionId,
    payment_amount: result.amount
  });
  return result;
}

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    const participantId = body.participant_id;
    if (!participantId) return Response.json({ error: 'participant_id is required' }, { status: 400 });

    const entities = base44.asServiceRole.entities;
    const now = Date.now();
    const sampledAt = new Date(now).toISOString();

    const participant = await entities.Participant
      .get(participantId)
      .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!participant) return Response.json({ error: 'משתתף לא נמצא' }, { status: 404 });

    if (participant.status === 'excluded' || participant.status === 'dropped') {
      return Response.json({
        status: 'excluded',
        reason: await exclusionReason(entities, participant),
        sampledAt
      });
    }
    if (participant.status === 'done') {
      return Response.json({
        status: 'done',
        payment: { interactionId: participant.payment_interaction_id || null, amount: participant.payment_amount || 0 },
        sampledAt
      });
    }

    let experiment = null;
    const getExperiment = async () => {
      if (!experiment) experiment = await entities.Experiment.get(participant.experiment_id);
      return experiment;
    };

    // A participant left in "playing" without a live interaction (a call that
    // failed between claiming and creating the interaction) is released back
    // to the pool on their next call.
    if (participant.status === 'playing') {
      const active = await activeInteractionFor(entities, participant);
      if (active) {
        return Response.json({
          status: 'playing',
          interactionId: active.id,
          interactionNumber: active.interaction_number,
          isTest: !!active.is_test,
          sampledAt
        });
      }
      const since = Date.parse(participant.updated_date || participant.created_date || '') || 0;
      if (now - since <= STUCK_MS) return Response.json({ status: 'playing', interactionId: null, sampledAt });
      await entities.Participant.update(participant.id, { status: 'waiting', last_seen_at: sampledAt });
      participant.status = 'waiting';
      participant.last_seen_at = sampledAt;
    }

    if ((participant.completed_interactions || 0) > 0) {
      const exp = await getExperiment();
      const totalInteractions = (exp.learning_rounds || 3) + 1;
      if ((participant.completed_interactions || 0) >= totalInteractions) {
        const payment = await finalizePayment(entities, participant, exp);
        return Response.json({ status: 'done', payment, sampledAt });
      }
    }

    const lastSeen = Date.parse(participant.last_seen_at || '') || 0;
    if (participant.status !== 'waiting' || now - lastSeen > HEARTBEAT_MS) {
      await entities.Participant.update(participant.id, { status: 'waiting', last_seen_at: sampledAt });
      participant.status = 'waiting';
      participant.last_seen_at = sampledAt;
    }

    const result = await runMatch(entities, participant, now, getExperiment);
    if (result.matched) {
      return Response.json({
        status: 'matched',
        interactionId: result.interactionId,
        interactionNumber: result.interactionNumber,
        isTest: result.isTest,
        role: result.role,
        pooled: result.pooled,
        sampledAt
      });
    }

    return Response.json({
      status: 'waiting',
      pooled: result.pooled,
      completedInteractions: participant.completed_interactions || 0,
      sampledAt
    });
  } catch (error) {
    return Response.json({ error: error.message || 'שגיאה בשידוך' }, { status: 500 });
  }
}