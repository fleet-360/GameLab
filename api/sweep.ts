// GET /api/sweep: the scheduled sweep, called by Vercel Cron with CRON_SECRET as a bearer token
// (vercel.json "crons"). Thin wrapper (CLAUDE.md): the pipeline is server/http.ts, the handler
// server/handlers/sweep.ts. Correctness never depends on it: every lobby and state request sweeps.
import { openNeonDb } from '../server/db/neon.js';
import { handleApiRequest } from '../server/http.js';

export default {
  fetch(request: Request): Promise<Response> {
    return handleApiRequest(request, { group: 'sweep', env: process.env, openDb: openNeonDb });
  },
};
