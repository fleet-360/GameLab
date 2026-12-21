// The researcher's side of a simulated class during and after play: the monitor (GET .../status)
// and the three CSV exports, downloaded over HTTP as a browser would. During the run each export
// must parse, match the CLAUDE.md columns and pass the spec section 13 checks; after it, every
// file must also match the database row for row, in the documented order, and the monitor's
// counts must match the database's.
import type pg from 'pg';
import type { ExperimentMonitor } from '../../src/lib/api-types.js';
import {
  checkSpec13,
  guarded,
  parseExportFile,
  spec13Problems,
  type ExportFileName,
  type ExportFiles,
  type Spec13Context,
  type Spec13Item,
} from '../helpers/export-check.js';
import type { Researcher } from './client.js';

const FILES: readonly ExportFileName[] = ['participants.csv', 'interactions.csv', 'events.csv'];

export interface ResearcherChecks {
  /** File downloads checked. */
  downloads: number;
  /** Monitor calls made. */
  monitors: number;
  /** The spec 13 items as the export after the run recorded them; empty if it could not be read. */
  spec13: Spec13Item[];
}

/** Downloads and parses the three files; a failure is reported as a problem. */
export async function downloadExports(
  researcher: Researcher,
  experimentId: string,
  problems: string[],
  when: string,
): Promise<ExportFiles | null> {
  const parsed: Partial<Record<ExportFileName, ReturnType<typeof parseExportFile>>> = {};
  for (const file of FILES) {
    const reply = await researcher.download(experimentId, file);
    if (reply.status !== 200) {
      problems.push(`${when}: ${file} answered ${reply.status}`);
      return null;
    }
    try {
      parsed[file] = parseExportFile(file, reply.text);
    } catch (error) {
      problems.push(`${when}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }
  return {
    participants: parsed['participants.csv'] ?? [],
    interactions: parsed['interactions.csv'] ?? [],
    events: parsed['events.csv'] ?? [],
  };
}

/** The files mid-session: their form and every spec 13 item. */
export async function checkExportsDuring(
  researcher: Researcher,
  context: Spec13Context,
  problems: string[],
): Promise<void> {
  const files = await downloadExports(researcher, context.experimentId, problems, 'during the session');
  if (files) problems.push(...spec13Problems(checkSpec13(files, { ...context, live: true })).map((p) => `during the session: ${p}`));
}

const text = (value: string | null | undefined) => value ?? '';
const decimal = (value: string | null) => (value === null ? '' : String(Number(value)));
const time = (value: Date | null) => (value === null ? '' : value.toISOString());

function compareRows(
  file: string,
  exported: readonly Record<string, string>[],
  stored: readonly Record<string, string>[],
  key: string,
  problems: string[],
): void {
  if (exported.length !== stored.length) problems.push(`${file}: ${exported.length} rows exported, ${stored.length} stored`);
  stored.forEach((row, index) => {
    const out = exported[index];
    if (!out) return;
    if (out[key] !== row[key]) {
      problems.push(`${file}: row ${index + 1} is ${out[key]}, the order says ${row[key]}`);
      return;
    }
    for (const [column, value] of Object.entries(row)) {
      if (out[column] !== value) problems.push(`${file}: ${row[key]} ${column} is ${JSON.stringify(out[column])}, stored ${JSON.stringify(value)}`);
    }
  });
}

/** The files and the monitor after the run, against the database. Returns the spec 13 items. */
export async function checkResearcherAfter(
  researcher: Researcher,
  pool: pg.Pool,
  context: Spec13Context,
  problems: string[],
): Promise<Spec13Item[]> {
  const id = context.experimentId;
  const files = await downloadExports(researcher, id, problems, 'after the run');
  if (!files) return [];
  const items = checkSpec13(files, context);
  problems.push(...spec13Problems(items).map((p) => `after the run: ${p}`));
  await compareWithDatabase(researcher, pool, id, files, problems);
  return items;
}

async function compareWithDatabase(
  researcher: Researcher,
  pool: pg.Pool,
  id: string,
  files: ExportFiles,
  problems: string[],
): Promise<void> {

  const participants = await pool.query<{
    id: string; identifier: string; status: string; completed_interactions: number; payment_interaction_id: string | null;
    payment_amount: string | null; excluded_reason: string | null; drop_reason: string | null; attempts: number; window_index: number;
    last_seen_at: Date | null; created_at: Date;
  }>(
    `SELECT p.id, p.identifier, p.status, p.completed_interactions, p.payment_interaction_id, p.payment_amount::text,
            p.excluded_reason, p.drop_reason, w.window_index, p.last_seen_at, p.created_at,
            (SELECT count(*)::int FROM comprehension_attempts a WHERE a.participant_id = p.id) AS attempts
       FROM participants p JOIN participation_windows w ON w.id = p.window_id
      WHERE p.experiment_id = $1 ORDER BY p.created_at, p.id`,
    [id],
  );
  compareRows('participants.csv', files.participants, participants.rows.map((p) => ({
    participant_id: p.id,
    identifier: guarded(p.identifier),
    window_index: String(p.window_index),
    quiz_attempts: String(p.attempts),
    status: p.status,
    completed_interactions: String(p.completed_interactions),
    payment_interaction_id: text(p.payment_interaction_id),
    payment_amount: decimal(p.payment_amount),
    excluded_reason: text(p.excluded_reason),
    reason: text(p.excluded_reason ?? p.drop_reason),
    last_seen_at: time(p.last_seen_at),
    created_date: time(p.created_at),
  })), 'participant_id', problems);

  const interactions = await pool.query<{
    id: string; status: string; mode: string; first_mover: number | null; final_payoff1: string | null; final_payoff2: string | null;
    change_count: number; started_at: Date; ended_at: Date | null; end_reason: string | null; pair_id: string;
    initial_action1_index: number | null; final_action2_index: number | null;
  }>(
    `SELECT id, status, mode, first_mover, final_payoff1::text, final_payoff2::text, change_count, started_at, ended_at,
            end_reason, pair_id, initial_action1_index, final_action2_index
       FROM interactions WHERE experiment_id = $1 ORDER BY started_at, id`,
    [id],
  );
  compareRows('interactions.csv', files.interactions, interactions.rows.map((i) => ({
    interaction_id: i.id,
    status: i.status,
    mode: i.mode,
    pair_id: i.pair_id,
    first_mover: i.first_mover === null ? '' : String(i.first_mover),
    initial_action1_index: i.initial_action1_index === null ? '' : String(i.initial_action1_index),
    final_action2_index: i.final_action2_index === null ? '' : String(i.final_action2_index),
    final_payoff1: decimal(i.final_payoff1),
    final_payoff2: decimal(i.final_payoff2),
    change_count: String(i.change_count),
    started_at: time(i.started_at),
    ended_at: time(i.ended_at),
    end_reason: text(i.end_reason),
  })), 'interaction_id', problems);

  const events = await pool.query<{
    id: string; interaction_id: string; participant_id: string | null; event_type: string; action_index: number | null;
    is_timeout: boolean; seen_at: Date | null; decision_ms: number | null; sequence: number; occurred_at: Date;
  }>(
    `SELECT e.id, e.interaction_id, e.participant_id, e.event_type, e.action_index, e.is_timeout, e.seen_at, e.decision_ms,
            e.sequence, e.occurred_at
       FROM events e JOIN interactions i ON i.id = e.interaction_id
      WHERE e.experiment_id = $1 ORDER BY i.started_at, i.id, e.sequence`,
    [id],
  );
  compareRows('events.csv', files.events, events.rows.map((e) => ({
    event_id: e.id,
    interaction_id: e.interaction_id,
    participant_id: text(e.participant_id),
    event_type: e.event_type,
    action_index: e.action_index === null ? '' : String(e.action_index),
    is_timeout: String(e.is_timeout),
    seen_at: time(e.seen_at),
    decision_ms: e.decision_ms === null ? '' : String(e.decision_ms),
    sequence: String(e.sequence),
    timestamp: time(e.occurred_at),
  })), 'event_id', problems);

  // The monitor after the run: its counts are the database's.
  const reply = await researcher.monitor(id);
  if (reply.status !== 200) {
    problems.push(`after the run: the monitor answered ${reply.status}`);
    return;
  }
  const m = reply.body;
  const byStatus: Record<string, number> = {};
  for (const p of participants.rows) byStatus[p.status] = (byStatus[p.status] ?? 0) + 1;
  for (const status of ['entering', 'waiting', 'playing', 'done', 'excluded', 'dropped'] as const) {
    if (m.participants[status] !== (byStatus[status] ?? 0)) problems.push(`monitor: ${status} ${m.participants[status]}, stored ${byStatus[status] ?? 0}`);
  }
  if (m.participants.total !== participants.rows.length) problems.push(`monitor: total ${m.participants.total}, stored ${participants.rows.length}`);
  const ended = participants.rows.filter((p) => p.excluded_reason ?? p.drop_reason).length;
  if (Object.values(m.reasons).reduce((sum, n) => sum + n, 0) !== ended) problems.push('monitor: the reasons do not add up to the excluded and dropped');
  const completed = interactions.rows.filter((i) => i.status === 'completed').length;
  if (m.interactions.completed !== completed || m.interactions.incomplete !== interactions.rows.length - completed || m.interactions.in_progress !== 0) {
    problems.push(`monitor: interactions ${JSON.stringify(m.interactions)}, stored ${completed} completed of ${interactions.rows.length}`);
  }
  if (m.active.length !== 0) problems.push(`monitor: ${m.active.length} interactions still shown in progress`);
  const entering = participants.rows.filter((p) => p.status === 'entering').map((p) => p.identifier);
  if (JSON.stringify(m.entering.map((e) => e.identifier)) !== JSON.stringify(entering)) problems.push('monitor: the entering list differs from the database');
  if (m.windows.length !== 1 || m.windows[0]?.state !== 'ended') problems.push(`monitor: the window is ${m.windows[0]?.state}, not ended`);
}

/** A monitor call during the run must answer, and agree with itself. */
export function monitorProblems(reply: { status: number; body: ExperimentMonitor }): string[] {
  if (reply.status !== 200) return [`during the session: the monitor answered ${reply.status}`];
  const m = reply.body;
  const sum = m.participants.entering + m.participants.waiting + m.participants.playing + m.participants.done + m.participants.excluded + m.participants.dropped;
  const problems: string[] = [];
  if (sum !== m.participants.total) problems.push('during the session: the monitor statuses do not add up to the total');
  if (m.active.length !== m.interactions.in_progress) problems.push('during the session: the monitor lists a different number of games in progress than it counts');
  if (m.cap.used > m.cap.limit) problems.push(`during the session: the cap shows ${m.cap.used} of ${m.cap.limit}`);
  return problems;
}
