import { secrets } from 'base44:runtime';

export default async function(req) {
  try {
    const body = await req.json();
    const adminPassword = secrets.get('ADMIN_PASSWORD');
    if (!body.password || body.password !== adminPassword) {
      return Response.json({ ok: false, error: 'סיסמה שגויה' }, { status: 401 });
    }
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}