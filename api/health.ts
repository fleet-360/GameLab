// GET /api/health. Thin wrapper (CLAUDE.md): the pipeline is server/http.ts, the handler
// server/handlers/health.ts. One Neon pool per request, ended before the response is returned.
import { openNeonDb } from '../server/db/neon.js';
import { handleApiRequest } from '../server/http.js';

export default {
  fetch(request: Request): Promise<Response> {
    return handleApiRequest(request, { group: 'health', env: process.env, openDb: openNeonDb });
  },
};
