// /api/admin/*: login, logout, session, games, experiments and windows. Thin wrapper (CLAUDE.md):
// vercel.json rewrites every /api/admin/... path here, server/routes.ts picks the handler, and
// server/http.ts checks the session cookie on the server before any admin route but the login runs.
import { openNeonDb } from '../server/db/neon.js';
import { handleApiRequest } from '../server/http.js';

export default {
  fetch(request: Request): Promise<Response> {
    return handleApiRequest(request, { group: 'admin', env: process.env, openDb: openNeonDb });
  },
};
