import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { secrets } from 'base44:runtime';

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    const adminPassword = secrets.get('ADMIN_PASSWORD');
    if (!body.admin_password || body.admin_password !== adminPassword) {
      return Response.json({ error: 'סיסמה שגויה' }, { status: 403 });
    }
    const experimentId = body.experiment_id;
    if (!experimentId) return Response.json({ error: 'חסר מזהה ניסוי' }, { status: 400 });

    const entities = base44.asServiceRole.entities;
    const page = await entities.Interaction
      .filter({ experiment_id: experimentId }, { limit: 500 });
    const items = page.items || [];

    // Participants are closed to the browser, so the status page gets its
    // counters here instead of reading the entity.
    const participantsPage = await entities.Participant
      .filter({ experiment_id: experimentId }, { limit: 500 });
    const people = participantsPage.items || [];
    const participants = { waiting: 0, playing: 0, done: 0, excluded: 0, total: people.length };
    for (const person of people) {
      if (person.status === 'waiting' || person.status === 'playing' || person.status === 'done') participants[person.status] += 1;
      else if (person.status === 'excluded' || person.status === 'dropped') participants.excluded += 1;
    }

    const rateLimit = await entities.RateLimitEvent
      .count({ created_date: { $gte: new Date(Date.now() - 10 * 60000).toISOString() } })
      .catch(() => 0);

    return Response.json({
      counts: {
        completed: items.filter(i => i.status === 'completed').length,
        in_progress: items.filter(i => i.status === 'in_progress').length,
        incomplete: items.filter(i => i.status === 'incomplete').length
      },
      participants,
      rateLimit
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}