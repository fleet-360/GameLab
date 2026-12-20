import { errorBody, errorForLog } from '../errors.js';
import type { Handler } from './types.js';

/**
 * GET /api/health: 200 when the database answers SELECT 1, 503 when it does not. Public, so it
 * says nothing else about the server; the cause goes to the server log.
 */
export const health: Handler = async (_input, { db }) => {
  try {
    await db.query('SELECT 1');
  } catch (error) {
    console.error('health: the database did not answer:', errorForLog(error));
    return { status: 503, body: { ok: false, ...errorBody('db_unavailable') } };
  }
  return { status: 200, body: { ok: true } };
};
