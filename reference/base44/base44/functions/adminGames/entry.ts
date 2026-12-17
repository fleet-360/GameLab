import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { isAdmin, forbidden, pickFields } from '../../shared/adminAuth.ts';

// Only these fields are ever written by an admin save.
const FIELDS = [
  'title', 'description', 'status', 'actions1', 'actions2', 'payoffs',
  'conversion', 'instructions', 'show_table', 'questions', 'review_note', 'is_example'
];

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    if (!isAdmin(body)) return forbidden();

    const entities = base44.asServiceRole.entities;
    const action = body.action;

    if (action === 'list') {
      const page = await entities.Game.filter({}, { sort: '-updated_date', limit: 500 });
      return Response.json({ games: page?.items || [] });
    }

    if (action === 'get') {
      if (!body.id) return Response.json({ error: 'חסר מזהה משחק' }, { status: 400 });
      const game = await entities.Game.get(body.id).catch(() => null);
      if (!game) return Response.json({ error: 'המשחק לא נמצא' }, { status: 404 });
      return Response.json({ game });
    }

    if (action === 'save') {
      const data = pickFields(body.data, FIELDS);
      if (!data.title) return Response.json({ error: 'חסר שם משחק' }, { status: 400 });
      const game = body.id
        ? await entities.Game.update(body.id, data)
        : await entities.Game.create(data);
      return Response.json({ game });
    }

    return Response.json({ error: 'פעולה לא מוכרת' }, { status: 400 });
  } catch (error) {
    console.error(`[adminGames] ${error?.message || error}`);
    return Response.json({ error: error.message || 'שגיאה בשמירת המשחק' }, { status: 500 });
  }
}