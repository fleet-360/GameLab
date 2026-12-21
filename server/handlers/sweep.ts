/**
 * GET /api/sweep: the scheduled sweep, called by Vercel Cron (daily on Hobby, which allows no more;
 * every minute on Pro). Vercel sends CRON_SECRET as a bearer token. The route sweeps every
 * experiment with interactions in progress or participants waiting, each through the same
 * 15-second claim as the lazy sweep, so it never repeats a recent request's work. Correctness never
 * depends on it (CLAUDE.md, "Sweep").
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { SweepReply } from '../../src/lib/api-types.js';
import { sweepExperiment } from '../sweep.js';
import { failure } from './admin-common.js';
import type { Handler } from './types.js';

export const CRON_ENV = ['CRON_SECRET'] as const;

const digest = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();

/** Compares digests in constant time, so neither the secret's content nor its length leaks. */
function bearerMatches(headers: Headers, secret: string): boolean {
  return timingSafeEqual(digest(headers.get('authorization') ?? ''), digest(`Bearer ${secret}`));
}

export const cronSweep: Handler<(typeof CRON_ENV)[number]> = async (input, { db, env, rng }) => {
  if (!bearerMatches(input.headers, env.CRON_SECRET)) return failure(401, 'sweep_unauthorized');
  const { rows } = await db.query<{ id: string }>(
    `SELECT x.id FROM experiments x
      WHERE EXISTS (SELECT 1 FROM interactions i WHERE i.experiment_id = x.id AND i.status = 'in_progress')
         OR EXISTS (SELECT 1 FROM participants p WHERE p.experiment_id = x.id AND p.status = 'waiting')
      ORDER BY x.id`,
  );
  const reply: SweepReply = { experiments: rows.length, swept: 0, interactions: 0, dropped: 0 };
  for (const { id } of rows) {
    const result = await sweepExperiment(db, id, rng);
    if (result.claimed) reply.swept += 1;
    reply.interactions += result.interactions;
    reply.dropped += result.dropped;
  }
  return { status: 200, body: reply };
};
