// Every admin action is checked on the server: the browser's session flag is a
// UI convenience only, never a permission.
import { secrets } from 'base44:runtime';

export function isAdmin(body) {
  const expected = secrets.get('ADMIN_PASSWORD');
  if (!expected) return false;
  const given = String(body?.admin_password || '');
  if (!given || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export function forbidden() {
  return Response.json({ error: 'סיסמת מנהל שגויה' }, { status: 403 });
}

export function pickFields(data, fields) {
  const out = {};
  for (const field of fields) {
    if (data && data[field] !== undefined) out[field] = data[field];
  }
  return out;
}