import { createClientFromRequest } from 'npm:@base44/sdk@0.8.44';
import { isInWindow, getNextWindow, publicGame } from '../../shared/gameLogic.ts';

export default async function(req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const experimentId = body.experiment_id;
    const identifier = (body.identifier || '').trim();
    if (!experimentId || !identifier) return Response.json({ error: 'חסרים פרטים' }, { status: 400 });

    const experiment = await base44.asServiceRole.entities.Experiment.get(experimentId);
    if (!experiment) return Response.json({ error: 'הניסוי לא נמצא' }, { status: 404 });
    if (experiment.status === 'closed') return Response.json({ error: 'הניסוי סגור להצטרפות' }, { status: 403 });

    const now = new Date();
    const windowIndex = isInWindow(experiment.windows, now);
    if (windowIndex < 0) {
      const next = getNextWindow(experiment.windows, now);
      return Response.json({
        status: 'outside_window',
        experiment: { title: experiment.title, game_title: experiment.game_title },
        nextWindow: next
      });
    }

    const existing = await base44.asServiceRole.entities.Participant.filter({ experiment_id: experimentId, identifier });
    if (existing && existing.length > 0) {
      const p = existing[0];
      if (p.status === 'excluded' || p.status === 'dropped') {
        return Response.json({ error: 'השתתפותך בניסוי זה הסתיימה.' }, { status: 403 });
      }
      return Response.json({ error: 'השתתפת כבר בניסוי זה. אין אפשרות להשתתף פעם נוספת.' }, { status: 409 });
    }

    const participant = await base44.asServiceRole.entities.Participant.create({
      experiment_id: experimentId,
      experiment_title: experiment.title,
      identifier,
      identifier_label: experiment.identifier_label || 'קוד משתתף',
      window_index: windowIndex,
      status: 'entering'
    });

    return Response.json({
      status: 'ok',
      participant,
      experiment: {
        id: experiment.id, title: experiment.title, game_title: experiment.game_title,
        learning_rounds: experiment.learning_rounds, mode: experiment.mode,
        decision_seconds: experiment.decision_seconds, conversion: experiment.conversion,
        identifier_label: experiment.identifier_label
      },
      game: publicGame(experiment.game_snapshot)
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}