/**
 * The lazy sweep (CLAUDE.md, "Sweep"): due dropouts are applied at the start of requests, at most
 * once every 15 seconds per experiment, claimed atomically through experiments.swept_at, so the
 * cron call is never needed for correct behaviour. Stage 3 sweeps the waiting pool (rule 9, Q21);
 * stage 4 adds due timeouts and dropouts in interactions.
 */
import type { Db } from './db/index.js';
import { readNow } from './db/index.js';
import { dropLeftWhileWaiting, lockExperiment, lockPool } from './participants.js';

/** At most one sweep per experiment in this many seconds. */
export const SWEEP_INTERVAL_SECONDS = 15;

/** Claims the experiment's sweep: true for one caller at most every 15 seconds. */
export async function claimSweep(db: Db, experimentId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE experiments SET swept_at = date_trunc('milliseconds', clock_timestamp())
      WHERE id = $1
        AND (swept_at IS NULL
             OR swept_at <= date_trunc('milliseconds', clock_timestamp()) - make_interval(secs => $2::int))
      RETURNING swept_at`,
    [experimentId, SWEEP_INTERVAL_SECONDS],
  );
  return rowCount > 0;
}

/** Rule 9 for the whole pool, under the experiment's lock: returns how many left as left_while_waiting. */
export async function sweepWaiting(db: Db, experimentId: string): Promise<number> {
  return db.transaction(async (tx) => {
    await lockExperiment(tx, experimentId);
    const rows = await lockPool(tx, experimentId, null);
    const now = await readNow(tx);
    return (await dropLeftWhileWaiting(tx, rows, now)).size;
  });
}

/** The sweep at the start of a request: does nothing unless this call wins the claim. */
export async function sweepExperiment(db: Db, experimentId: string): Promise<{ claimed: boolean; dropped: number }> {
  if (!(await claimSweep(db, experimentId))) return { claimed: false, dropped: 0 };
  return { claimed: true, dropped: await sweepWaiting(db, experimentId) };
}
