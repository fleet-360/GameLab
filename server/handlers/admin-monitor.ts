/**
 * GET /api/admin/experiments/:id/status, the live monitor (spec section 15): participants by
 * status and reason, live participants, the cap's use (rule 16, Q14), interactions by status and
 * those in progress, each window's state, and the participants still entering with whether one
 * may be released (Q23). It runs the lazy sweep first, so due timeouts and drops are counted.
 * Counts come from GROUP BY queries with no cap. Every figure is read in one read-only REPEATABLE
 * READ transaction, so all of them come from one snapshot: under the default READ COMMITTED each
 * query would see its own, and a game ending between two of them would make the count of games in
 * progress and their list disagree.
 */
import { countsTowardCap, LIVE_WINDOW_MS } from '../../src/engine/index.js';
import type {
  ExperimentMode,
  ExperimentMonitor,
  MonitorEntering,
  MonitorInteraction,
  MonitorWindow,
  ParticipantReason,
  ParticipantStatus,
  WindowState,
} from '../../src/lib/api-types.js';
import { readNow, type Queryable } from '../db/index.js';
import { readCapRows } from '../participants.js';
import { sweepExperiment } from '../sweep.js';
import { BAD_ID, failure, iso, pathId } from './admin-common.js';
import type { AdminHandler, HandlerResult } from './types.js';

const STATUSES: readonly ParticipantStatus[] = ['entering', 'waiting', 'playing', 'done', 'excluded', 'dropped'];
const REASONS: readonly ParticipantReason[] = [
  'quiz_failed',
  'missed_both_chances',
  'no_heartbeat',
  'turn_not_seen',
  'left_while_waiting',
];

/** The window's state at `now`: each boundary belongs to the state that ends there. */
export function windowState(
  window: { join_opens_at: Date; join_closes_at: Date; session_ends_at: Date },
  now: Date,
): WindowState {
  const at = now.getTime();
  if (at < window.join_opens_at.getTime()) return 'upcoming';
  if (at <= window.join_closes_at.getTime()) return 'joining';
  if (at <= window.session_ends_at.getTime()) return 'session';
  return 'ended';
}

interface ExperimentRow {
  participant_cap: number;
  swept_at: Date | null;
}

async function participantCounts(q: Queryable, experimentId: string) {
  const { rows } = await q.query<{ status: ParticipantStatus; reason: ParticipantReason | null; n: number }>(
    `SELECT status, coalesce(excluded_reason, drop_reason) AS reason, count(*)::int AS n
       FROM participants WHERE experiment_id = $1
      GROUP BY 1, 2`,
    [experimentId],
  );
  const participants = Object.fromEntries([...STATUSES.map((s) => [s, 0]), ['total', 0]]) as ExperimentMonitor['participants'];
  const reasons = Object.fromEntries(REASONS.map((r) => [r, 0])) as ExperimentMonitor['reasons'];
  for (const row of rows) {
    participants[row.status] += row.n;
    participants.total += row.n;
    if (row.reason !== null) reasons[row.reason] += row.n;
  }
  return { participants, reasons };
}

async function interactionCounts(q: Queryable, experimentId: string) {
  const { rows } = await q.query<{ status: keyof ExperimentMonitor['interactions']; n: number }>(
    `SELECT status, count(*)::int AS n FROM interactions WHERE experiment_id = $1 GROUP BY 1`,
    [experimentId],
  );
  const counts: ExperimentMonitor['interactions'] = { in_progress: 0, completed: 0, incomplete: 0 };
  for (const row of rows) counts[row.status] = row.n;
  return counts;
}

async function activeInteractions(q: Queryable, experimentId: string): Promise<MonitorInteraction[]> {
  const { rows } = await q.query<{
    id: string;
    mode: ExperimentMode;
    phase: 'initial' | 'turn';
    current_turn: 1 | 2 | null;
    change_count: number;
    started_at: Date;
    identifier1: string;
    number1: number;
    test1: boolean;
    seen1: Date | null;
    identifier2: string;
    number2: number;
    test2: boolean;
    seen2: Date | null;
  }>(
    `SELECT i.id, i.mode, i.phase, i.current_turn, i.change_count, i.started_at,
            p1.identifier AS identifier1, i.participant1_interaction_number AS number1,
            i.participant1_is_test AS test1, i.p1_last_seen_at AS seen1,
            p2.identifier AS identifier2, i.participant2_interaction_number AS number2,
            i.participant2_is_test AS test2, i.p2_last_seen_at AS seen2
       FROM interactions i
       JOIN participants p1 ON p1.id = i.participant1_id
       JOIN participants p2 ON p2.id = i.participant2_id
      WHERE i.experiment_id = $1 AND i.status = 'in_progress'
      ORDER BY i.started_at, i.id`,
    [experimentId],
  );
  return rows.map((row) => ({
    id: row.id,
    mode: row.mode,
    phase: row.phase,
    current_turn: row.current_turn,
    change_count: row.change_count,
    started_at: iso(row.started_at),
    participant1: { identifier: row.identifier1, interaction_number: row.number1, is_test: row.test1, last_seen_at: iso(row.seen1) },
    participant2: { identifier: row.identifier2, interaction_number: row.number2, is_test: row.test2, last_seen_at: iso(row.seen2) },
  }));
}

async function windows(q: Queryable, experimentId: string, now: Date): Promise<MonitorWindow[]> {
  const { rows } = await q.query<{
    window_index: number;
    join_opens_at: Date;
    join_closes_at: Date;
    session_ends_at: Date;
    participant_count: number;
  }>(
    `SELECT w.window_index, w.join_opens_at, w.join_closes_at, w.session_ends_at,
            (SELECT count(*)::int FROM participants p WHERE p.window_id = w.id) AS participant_count
       FROM participation_windows w
      WHERE w.experiment_id = $1
      ORDER BY w.window_index`,
    [experimentId],
  );
  return rows.map((row) => ({
    window_index: row.window_index,
    state: windowState(row, now),
    join_opens_at: iso(row.join_opens_at),
    join_closes_at: iso(row.join_closes_at),
    session_ends_at: iso(row.session_ends_at),
    participant_count: row.participant_count,
  }));
}

async function entering(q: Queryable, experimentId: string): Promise<MonitorEntering[]> {
  const { rows } = await q.query<{
    identifier: string;
    window_index: number;
    created_at: Date;
    last_seen_at: Date | null;
    attempts: number;
  }>(
    `SELECT p.identifier, w.window_index, p.created_at, p.last_seen_at,
            (SELECT count(*)::int FROM comprehension_attempts a WHERE a.participant_id = p.id) AS attempts
       FROM participants p
       JOIN participation_windows w ON w.id = p.window_id
      WHERE p.experiment_id = $1 AND p.status = 'entering'
      ORDER BY p.created_at, p.id`,
    [experimentId],
  );
  return rows.map((row) => ({
    identifier: row.identifier,
    window_index: row.window_index,
    joined_at: iso(row.created_at),
    last_seen_at: iso(row.last_seen_at),
    quiz_attempts: row.attempts,
    releasable: row.attempts === 0,
  }));
}

export const experimentMonitor: AdminHandler = async (input, { db, rng }) => {
  const id = pathId(input);
  if (!id) return BAD_ID;
  const found = await db.query<ExperimentRow>('SELECT participant_cap FROM experiments WHERE id = $1', [id]);
  if (found.rowCount === 0) return failure(404, 'experiment_not_found');
  await sweepExperiment(db, id, rng);
  return db.transaction(async (tx): Promise<HandlerResult> => {
    // Before the first query, which takes the snapshot (the Db's SET LOCAL statements take none).
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const now = await readNow(tx);
    const experiment = (
      await tx.query<ExperimentRow>('SELECT participant_cap, swept_at FROM experiments WHERE id = $1', [id])
    ).rows[0];
    if (!experiment) return failure(404, 'experiment_not_found');
    const { participants, reasons } = await participantCounts(tx, id);
    const live = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM participants
        WHERE experiment_id = $1 AND status IN ('entering', 'waiting', 'playing')
          AND last_seen_at >= $2::timestamptz - make_interval(secs => $3::double precision)`,
      [id, now, LIVE_WINDOW_MS / 1000],
    );
    const capRows = await readCapRows(tx, id);
    const body: ExperimentMonitor = {
      serverNow: iso(now),
      swept_at: iso(experiment.swept_at),
      participants,
      reasons,
      live: live.rows[0]?.n ?? 0,
      cap: { used: capRows.filter((row) => countsTowardCap(row, now)).length, limit: experiment.participant_cap },
      interactions: await interactionCounts(tx, id),
      active: await activeInteractions(tx, id),
      windows: await windows(tx, id, now),
      entering: await entering(tx, id),
    };
    return { status: 200, body };
  });
};
