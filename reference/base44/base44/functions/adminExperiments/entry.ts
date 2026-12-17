import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';
import { isAdmin, forbidden, pickFields } from '../../shared/adminAuth.ts';

const FIELDS = [
  'title', 'game_id', 'game_title', 'game_snapshot', 'learning_rounds',
  'decision_seconds', 'mode', 'conversion', 'identifier_label', 'windows', 'status'
];
const STATUSES = ['planned', 'active', 'closed'];

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    if (!isAdmin(body)) return forbidden();

    const entities = base44.asServiceRole.entities;
    const action = body.action;

    if (action === 'list') {
      const page = await entities.Experiment.filter({}, { sort: '-updated_date', limit: 500 });
      return Response.json({ experiments: page?.items || [] });
    }

    if (action === 'get') {
      if (!body.id) return Response.json({ error: 'חסר מזהה ניסוי' }, { status: 400 });
      const experiment = await entities.Experiment.get(body.id).catch(() => null);
      if (!experiment) return Response.json({ error: 'הניסוי לא נמצא' }, { status: 404 });
      return Response.json({ experiment });
    }

    if (action === 'save') {
      const data = pickFields(body.data, FIELDS);
      if (!data.title || !data.game_id) return Response.json({ error: 'חסרים פרטי ניסוי' }, { status: 400 });
      const experiment = body.id
        ? await entities.Experiment.update(body.id, data)
        : await entities.Experiment.create(data);
      return Response.json({ experiment });
    }

    if (action === 'set_status') {
      if (!body.id || !STATUSES.includes(body.status)) {
        return Response.json({ error: 'בקשה לא חוקית' }, { status: 400 });
      }
      const experiment = await entities.Experiment.update(body.id, { status: body.status });
      return Response.json({ experiment });
    }

    return Response.json({ error: 'פעולה לא מוכרת' }, { status: 400 });
  } catch (error) {
    console.error(`[adminExperiments] ${error?.message || error}`);
    return Response.json({ error: error.message || 'שגיאה בשמירת הניסוי' }, { status: 500 });
  }
}