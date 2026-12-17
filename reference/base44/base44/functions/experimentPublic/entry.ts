import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { publicGame } from '../../shared/gameLogic.ts';

// The participant-facing read path. Participant and Experiment are closed to
// the browser, so the join screen gets exactly what it needs here, and a
// participant only ever receives their own record.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    const experimentId = body.experiment_id;
    const participantId = body.participant_id || null;
    if (!experimentId) return Response.json({ error: 'חסר מזהה ניסוי' }, { status: 400 });

    const entities = base44.asServiceRole.entities;
    const experiment = await entities.Experiment.get(experimentId).catch(() => null);
    if (!experiment) return Response.json({ error: 'הניסוי לא נמצא' }, { status: 404 });

    let participant = null;
    if (participantId) {
      const found = await entities.Participant.get(participantId).catch(() => null);
      if (found && found.experiment_id === experimentId) {
        participant = {
          id: found.id,
          experiment_id: found.experiment_id,
          identifier: found.identifier,
          status: found.status,
          quiz_passed: !!found.quiz_passed,
          quiz_attempts: found.quiz_attempts || 0,
          excluded_reason: found.excluded_reason || '',
          payment_interaction_id: found.payment_interaction_id || null,
          payment_amount: found.payment_amount || 0
        };
      }
    }

    return Response.json({
      experiment: {
        id: experiment.id,
        title: experiment.title,
        game_title: experiment.game_title,
        learning_rounds: experiment.learning_rounds,
        mode: experiment.mode,
        decision_seconds: experiment.decision_seconds,
        identifier_label: experiment.identifier_label,
        status: experiment.status,
        windows: experiment.windows || []
      },
      game: publicGame(experiment.game_snapshot),
      participant
    });
  } catch (error) {
    console.error(`[experimentPublic] ${error?.message || error}`);
    return Response.json({ error: error.message || 'שגיאה בטעינת הניסוי' }, { status: 500 });
  }
}