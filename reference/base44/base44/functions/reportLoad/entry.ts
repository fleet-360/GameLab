import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';

// The browser reports server load through this function only: the report is
// tied to an interaction the caller takes part in, and one report per minute
// per participant is accepted, so the entity cannot be flooded.
const WINDOW_MS = 60000;

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    const interactionId = body.interaction_id;
    const participantId = body.participant_id;
    if (!interactionId || !participantId) {
      return Response.json({ error: 'חסרים פרטים' }, { status: 400 });
    }

    const entities = base44.asServiceRole.entities;
    const interaction = await entities.Interaction.get(interactionId).catch(() => null);
    if (!interaction) return Response.json({ error: 'האינטראקציה לא נמצאה' }, { status: 404 });
    if (interaction.participant1_id !== participantId && interaction.participant2_id !== participantId) {
      return Response.json({ error: 'אינך שייך לאינטראקציה זו' }, { status: 403 });
    }

    const since = new Date(Date.now() - WINDOW_MS).toISOString();
    const recent = await entities.RateLimitEvent
      .filter({ participant_id: participantId, created_date: { $gte: since } }, { limit: 1 })
      .catch(() => ({ items: [] }));
    if ((recent?.items || []).length) return Response.json({ ok: true, throttled: true });

    await entities.RateLimitEvent.create({
      participant_id: participantId,
      interaction_id: interactionId,
      source: String(body.source || 'browser').slice(0, 40),
      detail: 'browser'
    });
    return Response.json({ ok: true });
  } catch (error) {
    console.error(`[reportLoad] ${error?.message || error}`);
    return Response.json({ error: error.message || 'שגיאה בדיווח עומס' }, { status: 500 });
  }
}