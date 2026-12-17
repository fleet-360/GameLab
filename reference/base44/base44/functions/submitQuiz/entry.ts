import { createClientFromRequest } from 'npm:@base44/sdk@0.8.44';

export default async function(req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const participantId = body.participant_id;
    const answers = body.answers;
    if (!participantId || !Array.isArray(answers)) return Response.json({ error: 'חסרים פרטים' }, { status: 400 });

    const participant = await base44.asServiceRole.entities.Participant.get(participantId);
    if (!participant) return Response.json({ error: 'משתתף לא נמצא' }, { status: 404 });

    const experiment = await base44.asServiceRole.entities.Experiment.get(participant.experiment_id);
    if (!experiment) return Response.json({ error: 'ניסוי לא נמצא' }, { status: 404 });
    const game = experiment.game_snapshot;
    const questions = game?.questions || [];

    const attempt = (participant.quiz_attempts || 0) + 1;
    const correct = questions.every((q, i) => q.correct === answers[i]);
    const results = [...(participant.quiz_results || []), { attempt, answers, passed: correct }];
    const failedOut = !correct && attempt >= 2;

    await base44.asServiceRole.entities.Participant.update(participantId, {
      quiz_attempts: attempt,
      quiz_passed: correct,
      quiz_results: results,
      status: correct ? 'waiting' : (failedOut ? 'excluded' : 'entering'),
      // The reason travels with the participant so the export explains itself.
      ...(failedOut ? { excluded_reason: 'quiz_failed' } : {})
    });

    return Response.json({
      passed: correct,
      attempt,
      maxAttempts: 2,
      excluded: !correct && attempt >= 2
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}