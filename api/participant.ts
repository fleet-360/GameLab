// /api/participant/*: the join page, join, session, comprehension check and lobby, and live play
// from stage 4, all in one function. Thin wrapper (CLAUDE.md): vercel.json rewrites every
// /api/participant/... path here, server/routes.ts picks the handler, and server/http.ts checks the
// participant token on the server before any route that needs one runs.
import { openNeonDb } from '../server/db/neon.js';
import { handleApiRequest } from '../server/http.js';

export default {
  fetch(request: Request): Promise<Response> {
    return handleApiRequest(request, { group: 'participant', env: process.env, openDb: openNeonDb });
  },
};
