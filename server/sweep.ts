/**
 * The lazy sweep (CLAUDE.md, "Sweep"): due timeouts and dropouts are applied at the start of
 * lobby and state requests (and stage 5's monitor and export), at most once every 15 seconds per
 * experiment, claimed atomically through experiments.swept_at, so the cron call is never needed
 * for correct behaviour. Step 1 brings the experiment's interactions up to date (rules 5, 6, 7);
 * step 2 drops waiting participants who left (rule 9, Q21). A failed step is logged and the
 * request that triggered the sweep still runs.
 */
import { nextLimit, type InteractionState, type Rng } from '../src/engine/index.js';
import type { Db } from './db/index.js';
import { readNow } from './db/index.js';
import { errorForLog } from './errors.js';
import { changeInteraction, INTERACTION_COLUMNS } from './interactions.js';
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

/**
 * Step 1: the experiment's interactions in progress whose next limit has passed (nextLimit), read
 * without locks; each then goes through changeInteraction in its own transaction, which applies
 * the limits again under the row's lock. A failed interaction is logged and skipped. Returns how
 * many interactions a limit changed.
 */
export async function sweepInteractions(db: Db, experimentId: string, rng: Rng): Promise<number> {
  const { rows } = await db.query<InteractionState & { server_now: Date }>(
    `SELECT ${INTERACTION_COLUMNS.join(', ')}, date_trunc('milliseconds', clock_timestamp()) AS server_now
       FROM interactions
      WHERE experiment_id = $1 AND status = 'in_progress'
      ORDER BY id`,
    [experimentId],
  );
  let changed = 0;
  for (const row of rows) {
    const limit = nextLimit(row);
    if (limit === null || limit.at >= row.server_now.getTime()) continue;
    try {
      const result = await changeInteraction(db, row.id, { kind: 'clock' }, rng);
      if (result !== null && result.events.length > 0) changed += 1;
    } catch (error) {
      console.error(`sweep: interaction ${row.id} failed:`, errorForLog(error));
    }
  }
  return changed;
}

export interface SweepResult {
  /** Whether this call won the 15-second claim; the steps run only then. */
  claimed: boolean;
  /** Interactions a due limit changed (step 1). */
  interactions: number;
  /** Waiting participants dropped as left_while_waiting (step 2). */
  dropped: number;
}

/**
 * The sweep at the start of a request: does nothing unless this call wins the claim. Interactions
 * first, so a player an ending sends back to the pool is checked by rule 9 in the same pass. It
 * never fails the request: a failed step is logged.
 */
export async function sweepExperiment(db: Db, experimentId: string, rng: Rng): Promise<SweepResult> {
  const result: SweepResult = { claimed: false, interactions: 0, dropped: 0 };
  try {
    result.claimed = await claimSweep(db, experimentId);
  } catch (error) {
    console.error(`sweep: the claim for experiment ${experimentId} failed:`, errorForLog(error));
  }
  if (!result.claimed) return result;
  result.interactions = await sweepInteractions(db, experimentId, rng);
  try {
    result.dropped = await sweepWaiting(db, experimentId);
  } catch (error) {
    console.error(`sweep: the waiting drop for experiment ${experimentId} failed:`, errorForLog(error));
  }
  return result;
}
