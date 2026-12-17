import { createClientFromRequest } from 'npm:@base44/sdk@0.8.44';
import { secrets } from 'base44:runtime';
import { buildSummaryCsv, buildEventsCsv, buildParticipantsCsv } from '../../shared/gameLogic.ts';

export default async function(req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const adminPassword = secrets.get('ADMIN_PASSWORD');
    if (!body.admin_password || body.admin_password !== adminPassword) {
      return Response.json({ error: 'סיסמה שגויה' }, { status: 403 });
    }
    const experimentId = body.experiment_id;
    if (!experimentId) return Response.json({ error: 'חסר מזהה ניסוי' }, { status: 400 });

    const [interactions, events, participants] = await Promise.all([
      base44.asServiceRole.entities.Interaction.filter({ experiment_id: experimentId }),
      base44.asServiceRole.entities.Event.filter({ experiment_id: experimentId }),
      base44.asServiceRole.entities.Participant.filter({ experiment_id: experimentId })
    ]);

    const summaryCsv = buildSummaryCsv(interactions, participants, events);
    const eventsCsv = buildEventsCsv(events, interactions, participants);
    const participantsCsv = buildParticipantsCsv(participants, events);

    return Response.json({
      summary: summaryCsv,
      events: eventsCsv,
      participants: participantsCsv,
      counts: { interactions: interactions.length, events: events.length, participants: participants.length }
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}